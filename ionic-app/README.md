# LUCKY — Ionic + Angular

App híbrido em Ionic com Angular. A versão atual mostra a distância do HC-SR04 e consulta a ponte serial executada no computador.

## Executar localmente

Requer Node.js `22.22.3+`, `24.15.0+` ou `26+` e npm.

```powershell
npm install
npm start -- --host 0.0.0.0 --port 8100
```

Abra `http://localhost:8100` no computador para acompanhar a interface. Para abrir em outro dispositivo na mesma rede, use `http://<IP-do-computador>:8100`.

## Testar com o Arduino

1. Com o Arduino desligado do USB, conecte o HC-SR04: `VCC → 5V`, `GND → GND`, `Trig → D7` e `Echo → D8`.
2. No Arduino IDE, selecione **Arduino Uno** e a porta da placa e grave `../arduino/lucky_ultrasonic/lucky_ultrasonic.ino` a 9600 baud. Feche o Monitor Serial após a gravação.
3. Na raiz `ArduinoIAAndroid`, execute `powershell -ExecutionPolicy Bypass -File .\bridge\lucky-bridge.ps1 -SerialPort COM5`, substituindo `COM5` se necessário.
4. Mantenha o celular e o computador na mesma rede Wi-Fi. Digite no LUCKY o IP mostrado pela ponte e toque em **Conectar**.

A ponte não tem autenticação. Use-a somente em uma rede local confiável; não abra portas no roteador nem a exponha à internet. Para interromper a ponte, pressione `Ctrl+C`.

## Temperatura e umidade com DHT11

Para usar o DHT11 junto com RFID, servo e HC-SR04, grave o sketch `../arduino/lucky_central/lucky_central.ino` no Uno e mantenha a ponte aberta. O sketch requer as bibliotecas Arduino **DHT sensor library** e **Adafruit Unified Sensor**, além de MFRC522 e Servo.

Com o USB desligado, olhe o DHT11 de quatro pinos pela frente com grade e pinos para baixo. Da esquerda para a direita: `1 → 5V`, `2 → D7`, `3 → sem ligação` e `4 → GND`. Ligue um resistor de 10 kΩ entre os pinos 1 e 2. A aba **Temperatura** contém o desenho e mostra temperatura e umidade a cada aproximadamente três segundos. Não conecte 12 V ao DHT11 nem aos pinos do Arduino.

Na aba, **Testar sensor** aguarda a próxima leitura emitida pelo sketch central e informa sucesso, erro de leitura ou falta de resposta da ponte.

## Sensor de chuva FC-37

Sem controladora, use um resistor de 10 kΩ e uma protoboard. Com o USB desconectado, ligue um pino da placa FC-37 ao 5V e o outro ao A0 e a uma ponta do resistor; ligue a outra ponta do resistor ao GND. Ambas as peças podem ser invertidas. Não molhe o Arduino, a protoboard ou as conexões. Desligue o USB e seque a placa após o teste: alimentação contínua com a placa molhada acelera a corrosão.

Após gravar o sketch central atualizado, a aba **Chuva** mostra o valor analógico de 0 a 1023. A aba e o painel indicam automaticamente possível água usando limites fixos aproximados: 50 para indicar molhado e 30 para retornar a seco. A sensibilidade varia com a água, o sensor e as ligações; a indicação pode não detectar poucas gotas ou fios soltos, e a placa pode permanecer molhada depois da chuva. Não use como proteção contra enchentes ou danos. Sem leitura recente, o estado fica indisponível. A gravação reinicia o Arduino, interrompe os equipamentos e deixa a posição da trava desconhecida até novo comando.

## Áudio experimental pelo USB

Os arquivos `../audio-usb/` e `../arduino/lucky_audio_usb/` são um protótipo separado do sketch central. A captura no PC e a transmissão ao Arduino ainda não foram validadas: neste computador a política de Controle de Aplicativo bloqueou a execução do programa de captura. Não grave o sketch experimental nem conecte o amplificador ao D3 com base no esquema P2 da aba **Som do PC**. A liberação deve ser resolvida pela administração da política antes de novos testes.

## Android

O projeto é Ionic/Angular com Capacitor. Com o Android SDK instalado:

```powershell
npm install
npm run build
npx cap add android
npx cap sync android
npx cap open android
```

Depois das alterações no app web, execute `npm run build` e `npm run cap:sync` antes de gerar o APK no Android Studio.
