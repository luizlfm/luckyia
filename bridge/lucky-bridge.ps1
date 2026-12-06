param(
    [string]$SerialPort = "COM5",
    [int]$BaudRate = 9600,
    [int]$ListenPort = 8765
)

$ErrorActionPreference = "Stop"
$serial = $null
$listener = $null
$latestReading = '{"status":"waiting"}'
$events = [System.Collections.Generic.List[object]]::new()
$eventSeq = 0
$commands = @{ ping = "i"; lcd = "l"; pulse = "p"; selftest = "t"; scan = "c"; stopscan = "s"; next = "n"; prev = "b"; busy = "r"; reset = "x"; rfidversion = "v"; espat = "a"; beep = "z"; led = "d"; servo = "m"; doorstatus = "q"; vol1 = "1"; vol2 = "2"; vol3 = "3"; vol4 = "4"; vol5 = "5"; som0 = "y0"; som1 = "y1"; som2 = "y2"; som3 = "y3"; som4 = "y4"; som5 = "y5"; som6 = "y6"; som7 = "y7"; som8 = "y8"; som9 = "y9" }

function Add-DeviceEvent {
    param([string]$Json)

    $script:eventSeq++
    $script:events.Add(@{ seq = $script:eventSeq; json = $Json })
    if ($script:events.Count -gt 200) {
        $script:events.RemoveAt(0)
    }
}

function Get-EventsJson {
    param([int]$After)

    $items = @($script:events | Where-Object { $_.seq -gt $After } | ForEach-Object { '{"seq":' + $_.seq + ',"event":' + $_.json + '}' })
    return '{"last":' + $script:eventSeq + ',"events":[' + ($items -join ',') + ']}'
}

function Send-HttpResponse {
    param(
        [System.Net.Sockets.TcpClient]$Client,
        [int]$StatusCode,
        [string]$Reason,
        [string]$Body
    )

    $stream = $Client.GetStream()
    $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $headers = @(
        "HTTP/1.1 $StatusCode $Reason"
        "Content-Type: application/json; charset=utf-8"
        "Access-Control-Allow-Origin: *"
        "Access-Control-Allow-Methods: GET, OPTIONS"
        "Access-Control-Allow-Headers: Content-Type"
        "Access-Control-Allow-Private-Network: true"
        "Cache-Control: no-store"
        "Connection: close"
        "Content-Length: $($bodyBytes.Length)"
        ""
        ""
    ) -join "`r`n"

    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headers)
    $stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($bodyBytes.Length -gt 0) {
        $stream.Write($bodyBytes, 0, $bodyBytes.Length)
    }
}

try {
    $serial = New-Object System.IO.Ports.SerialPort(
        $SerialPort,
        $BaudRate,
        [System.IO.Ports.Parity]::None,
        8,
        [System.IO.Ports.StopBits]::One
    )
    $serial.NewLine = "`n"
    $serial.ReadTimeout = 100
    $serial.Open()

    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $ListenPort)
    $listener.Start()

    Write-Host "LUCKY lendo o Arduino em $SerialPort ($BaudRate baud)."
    Write-Host "API local disponível na porta $ListenPort."
    Write-Host "IP(s) deste computador para digitar no app:"
    Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -ne "127.0.0.1" -and
            $_.IPAddress -notlike "169.254.*" -and
            $_.PrefixOrigin -ne "WellKnown"
        } |
        Select-Object -ExpandProperty IPAddress -Unique |
        ForEach-Object { Write-Host "  $_" }
    Write-Host "Use apenas em uma rede confiável. Pressione Ctrl+C para parar."

    while ($true) {
        try {
            $line = $serial.ReadLine().Trim()
            if ($line.StartsWith("{") -and $line.EndsWith("}")) {
                if ($line -match '"type"\s*:\s*"distance"') {
                    $latestReading = $line
                } else {
                    Add-DeviceEvent -Json $line
                }
            }
        } catch [System.TimeoutException] {
        } catch [System.IO.IOException], [System.InvalidOperationException], [System.UnauthorizedAccessException] {
            Write-Host "Porta serial indisponível ($($_.Exception.Message)); tentando reconectar..."
            $latestReading = '{"status":"waiting"}'
            try { $serial.Close() } catch {}
            Start-Sleep -Milliseconds 1500
            try { $serial.Open() } catch { Write-Host "Aguardando $SerialPort voltar..." }
        }

        if ($listener.Pending()) {
            $client = $listener.AcceptTcpClient()
            try {
                $client.ReceiveTimeout = 1500
                $client.SendTimeout = 1500
                $reader = New-Object System.IO.StreamReader($client.GetStream(), [System.Text.Encoding]::ASCII)
                $requestLine = $reader.ReadLine()
                while ($null -ne ($header = $reader.ReadLine()) -and $header.Length -gt 0) {
                }

                if ($requestLine -match '^OPTIONS ') {
                    Send-HttpResponse -Client $client -StatusCode 204 -Reason "No Content" -Body ""
                } elseif ($requestLine -match '^GET /reading(?:\?| )') {
                    Send-HttpResponse -Client $client -StatusCode 200 -Reason "OK" -Body $latestReading
                } elseif ($requestLine -match '^GET /health(?:\?| )') {
                    Send-HttpResponse -Client $client -StatusCode 200 -Reason "OK" -Body '{"status":"ok"}'
                } elseif ($requestLine -match '^GET /reconnect(?:\?| )') {
                    try { $serial.Close() } catch {}
                    $latestReading = '{"status":"waiting"}'
                    try {
                        $serial.Open()
                        Send-HttpResponse -Client $client -StatusCode 200 -Reason "OK" -Body '{"status":"reconnecting"}'
                    } catch {
                        Send-HttpResponse -Client $client -StatusCode 503 -Reason "Service Unavailable" -Body '{"error":"Porta serial indisponível"}'
                    }
                } elseif ($requestLine -match '^GET /events(?:\?after=(\d+))?') {
                    $after = if ($Matches[1]) { [int]$Matches[1] } else { 0 }
                    Send-HttpResponse -Client $client -StatusCode 200 -Reason "OK" -Body (Get-EventsJson -After $after)
                } elseif ($requestLine -match '^GET /command\?name=contrast&level=([0-9])') {
                    try {
                        $serial.Write($Matches[1])
                        Send-HttpResponse -Client $client -StatusCode 200 -Reason "OK" -Body ('{"sent":"contrast","after":' + $eventSeq + '}')
                    } catch {
                        Send-HttpResponse -Client $client -StatusCode 503 -Reason "Service Unavailable" -Body '{"error":"Porta serial indisponível"}'
                    }
                } elseif ($requestLine -match '^GET /command\?name=([a-z]+[0-9]?)') {
                    $name = $Matches[1]
                    if ($commands.ContainsKey($name)) {
                        try {
                            $serial.Write($commands[$name])
                            Send-HttpResponse -Client $client -StatusCode 200 -Reason "OK" -Body ('{"sent":"' + $name + '","after":' + $eventSeq + '}')
                        } catch {
                            Send-HttpResponse -Client $client -StatusCode 503 -Reason "Service Unavailable" -Body '{"error":"Porta serial indisponível"}'
                        }
                    } else {
                        Send-HttpResponse -Client $client -StatusCode 400 -Reason "Bad Request" -Body '{"error":"Comando desconhecido"}'
                    }
                } else {
                    Send-HttpResponse -Client $client -StatusCode 404 -Reason "Not Found" -Body '{"error":"Use /reading, /health, /events ou /command"}'
                }
            } catch [System.IO.IOException] {
                Write-Host "Falha ao responder a uma requisição local: $($_.Exception.Message)"
            } finally {
                $client.Close()
            }
        }
    }
} finally {
    if ($listener) {
        $listener.Stop()
    }
    if ($serial -and $serial.IsOpen) {
        $serial.Close()
    }
}
