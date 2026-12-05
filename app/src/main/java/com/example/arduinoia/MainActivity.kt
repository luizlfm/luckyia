package com.example.arduinoia

import android.app.Activity
import android.content.res.ColorStateList
import android.graphics.Color
import android.os.Bundle
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val connecting = AtomicBoolean(false)
    private val connectionCancelled = AtomicBoolean(false)
    @Volatile private var activeSocket: Socket? = null

    private lateinit var addressInput: EditText
    private lateinit var connectionButton: Button
    private lateinit var statusView: TextView
    private lateinit var distanceView: TextView
    private lateinit var detailView: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(24.dp, 24.dp, 24.dp, 24.dp)
            setBackgroundColor(Color.rgb(7, 11, 20))
        }

        content.addView(
            ImageView(this).apply {
                setImageResource(R.drawable.auron_logo)
                contentDescription = "Logo AURON"
                adjustViewBounds = true
                scaleType = ImageView.ScaleType.FIT_CENTER
            },
            fullWidth()
        )

        content.addView(
            textView(
                "Teste do Arduino Uno pelo USB do computador e pela rede Wi-Fi local.",
                16f,
                Color.LTGRAY
            ).apply {
                setPadding(0, 12.dp, 0, 20.dp)
            },
            fullWidth()
        )

        content.addView(textView("Conectar ao computador", 20f, CYAN), fullWidth())
        content.addView(
            textView("Coloque o celular e o computador na mesma rede Wi-Fi.", 14f, Color.LTGRAY)
                .apply { setPadding(0, 6.dp, 0, 8.dp) },
            fullWidth()
        )

        addressInput = EditText(this).apply {
            hint = "IP do computador (ex.: 192.168.1.20)"
            setSingleLine(true)
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            inputType = android.text.InputType.TYPE_CLASS_TEXT or
                android.text.InputType.TYPE_TEXT_VARIATION_URI
            setPadding(12.dp, 8.dp, 12.dp, 8.dp)
            backgroundTintList = ColorStateList.valueOf(CYAN)
        }
        content.addView(addressInput, fullWidth())

        connectionButton = Button(this).apply {
            text = "Conectar"
            backgroundTintList = ColorStateList.valueOf(CYAN)
            setTextColor(Color.rgb(5, 15, 25))
            setOnClickListener {
                if (activeSocket != null || connecting.get()) {
                    disconnect()
                } else {
                    connectToBridge()
                }
            }
        }
        content.addView(connectionButton, fullWidth())

        statusView = textView("Status: desconectado", 16f, Color.LTGRAY).apply {
            setPadding(0, 12.dp, 0, 18.dp)
        }
        content.addView(statusView, fullWidth())

        content.addView(textView("Sensor ultrassônico HC-SR04", 20f, CYAN), fullWidth())
        distanceView = textView("-- cm", 36f, Color.WHITE).apply {
            setPadding(0, 12.dp, 0, 0)
        }
        content.addView(distanceView, fullWidth())

        detailView = textView(
            "Aguardando dados do Arduino. O sketch precisa estar gravado na placa.",
            15f,
            Color.LTGRAY
        ).apply {
            setPadding(0, 8.dp, 0, 18.dp)
        }
        content.addView(detailView, fullWidth())

        content.addView(
            textView(
                "Este teste lê somente o sensor ligado aos pinos 7 e 8. Câmeras, RFID e outros módulos ainda não estão integrados.",
                14f,
                Color.LTGRAY
            ),
            fullWidth()
        )

        setContentView(ScrollView(this).apply { addView(content) })
    }

    private fun connectToBridge() {
        val host = addressInput.text.toString().trim()
        if (host.isEmpty()) {
            statusView.text = "Digite o IP do computador."
            return
        }
        if (!connecting.compareAndSet(false, true)) return

        connectionCancelled.set(false)
        connectionButton.text = "Cancelar conexão"
        statusView.text = "Conectando ao computador..."

        worker.execute {
            val socket = Socket()
            activeSocket = socket
            try {
                socket.connect(InetSocketAddress(host, BRIDGE_PORT), CONNECT_TIMEOUT_MS)
                if (connectionCancelled.get()) return@execute
                runOnUiThread {
                    connectionButton.text = "Desconectar"
                    statusView.text = "Conectado ao computador; aguardando leituras..."
                }

                val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
                while (!Thread.currentThread().isInterrupted) {
                    val line = reader.readLine() ?: break
                    showReading(line)
                }
                if (!connectionCancelled.get()) {
                    showConnectionEnded("A ponte encerrou a conexão.")
                }
            } catch (error: Exception) {
                if (!connectionCancelled.get() && !Thread.currentThread().isInterrupted) {
                    showConnectionEnded("Não conectou: ${error.message ?: "verifique IP, Wi-Fi e ponte"}.")
                }
            } finally {
                activeSocket = null
                connecting.set(false)
                try {
                    socket.close()
                } catch (_: Exception) {
                    // A conexão pode já ter sido fechada pelo botão.
                }
                runOnUiThread {
                    connectionButton.text = "Conectar"
                    connectionButton.isEnabled = true
                    if (connectionCancelled.get()) statusView.text = "Desconectado."
                }
            }
        }
    }

    private fun showReading(line: String) {
        val distance = DISTANCE_PATTERN.find(line)?.groupValues?.get(1)?.toFloatOrNull()
        runOnUiThread {
            if (distance == null) {
                distanceView.text = "-- cm"
                detailView.text = "Sem eco recebido. Confira o alvo e os fios do sensor."
            } else {
                distanceView.text = String.format(java.util.Locale.getDefault(), "%.1f cm", distance)
                detailView.text = "Leitura recebida do Arduino pela rede local."
            }
        }
    }

    private fun showConnectionEnded(message: String) {
        runOnUiThread {
            statusView.text = message
            connectionButton.text = "Conectar"
        }
    }

    private fun disconnect() {
        connectionCancelled.set(true)
        try {
            activeSocket?.close()
        } catch (_: Exception) {
            statusView.text = "Não foi possível fechar a conexão."
        }
        activeSocket = null
        if (connecting.get()) {
            connectionButton.text = "Desconectando..."
            connectionButton.isEnabled = false
        } else {
            connectionButton.text = "Conectar"
            statusView.text = "Desconectado."
        }
    }

    override fun onDestroy() {
        disconnect()
        worker.shutdownNow()
        super.onDestroy()
    }

    private fun textView(textValue: String, size: Float, color: Int) =
        TextView(this).apply {
            text = textValue
            textSize = size
            setTextColor(color)
        }

    private fun fullWidth() = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    )

    private val Int.dp: Int
        get() = (this * resources.displayMetrics.density).toInt()

    companion object {
        private const val BRIDGE_PORT = 8765
        private const val CONNECT_TIMEOUT_MS = 5000
        private val CYAN = Color.rgb(0, 210, 255)
        private val DISTANCE_PATTERN = Regex("\"cm\"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)")
    }
}
