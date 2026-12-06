using System.IO.Ports;
using NAudio.Wave;
using NAudio.Wave.SampleProviders;

if (!OperatingSystem.IsWindows())
{
    Console.Error.WriteLine("Este teste requer Windows e captura WASAPI.");
    return 1;
}

bool checkAudio = args.Length == 1 && args[0] == "--check-audio";
if (!checkAudio && (args.Length != 1 || !SerialPort.GetPortNames().Contains(args[0], StringComparer.OrdinalIgnoreCase)))
{
    Console.Error.WriteLine("Informe uma porta serial existente: dotnet run -- COM5");
    return 1;
}

using var capture = new WasapiLoopbackCapture();
var buffered = new BufferedWaveProvider(capture.WaveFormat)
{
    BufferDuration = TimeSpan.FromMilliseconds(250),
    DiscardOnBufferOverflow = true,
    ReadFully = true,
};
ISampleProvider resampled = new WdlResamplingSampleProvider(buffered.ToSampleProvider(), 8000);
int channels = resampled.WaveFormat.Channels;
var floats = new float[64 * channels];
var bytes = new byte[64];
using var stop = new CancellationTokenSource();

Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    stop.Cancel();
};

Exception? captureFailure = null;
capture.DataAvailable += (_, e) => buffered.AddSamples(e.Buffer, 0, e.BytesRecorded);
capture.RecordingStopped += (_, e) =>
{
    if (e.Exception != null)
    {
        captureFailure = e.Exception;
        stop.Cancel();
    }
};

try
{
    if (checkAudio)
    {
        capture.StartRecording();
        Thread.Sleep(1000);
        resampled.Read(floats, 0, floats.Length);
        Console.WriteLine($"Captura WASAPI disponível: {capture.WaveFormat}; canais: {channels}.");
        return 0;
    }

    using var port = new SerialPort(args[0], 115200) { ReadTimeout = 5000, WriteTimeout = 2000 };
    port.Open();
    capture.StartRecording();
    Console.WriteLine($"Capturando o dispositivo de saída padrão do Windows e enviando pela {args[0]}.");
    Console.WriteLine("Áudio experimental mono; pressione Ctrl+C para parar.");
    while (!stop.IsCancellationRequested)
    {
        int request;
        try { request = port.ReadByte(); }
        catch (TimeoutException)
        {
            throw new InvalidOperationException("O Arduino não respondeu. Verifique a porta e o sketch lucky_audio_usb.");
        }
        if (request != 'R') continue;
        resampled.Read(floats, 0, floats.Length);
        for (int i = 0; i < bytes.Length; i++)
        {
            float value = 0;
            for (int channel = 0; channel < channels; channel++)
                value += floats[i * channels + channel];
            value = Math.Clamp(value / channels, -1f, 1f);
            bytes[i] = (byte)Math.Clamp((int)Math.Round((value + 1f) * 127.5f), 0, 255);
        }
        port.Write(bytes, 0, bytes.Length);
    }
    if (captureFailure != null) throw new InvalidOperationException("Falha na captura do áudio.", captureFailure);
}
catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException or TimeoutException)
{
    Console.Error.WriteLine($"Erro: {error.Message}");
    return 1;
}
finally
{
    capture.StopRecording();
}

return 0;
