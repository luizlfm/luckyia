#!/data/data/com.termux/files/usr/bin/sh
# LUCKY — instala a ponte das câmeras no celular antigo (Termux).
# Rodar no Termux, com o celular no Wi-Fi de casa e o PC com a ponte do LUCKY ligada:
#   curl -fsSL http://IP-DO-PC:8766/celular/instalar.sh | sh
BASE='__BASE__'
echo "LUCKY: instalando a ponte das câmeras (pode levar alguns minutos)..."
yes | pkg update >/dev/null 2>&1
pkg install -y nodejs-lts ffmpeg termux-api >/dev/null 2>&1 || { echo "Falhou a instalação dos pacotes. Confira a internet e rode de novo."; exit 1; }

mkdir -p ~/lucky && cd ~/lucky || exit 1
for f in lucky-phone-bridge.mjs lucky-camera-core.mjs lucky-live.mjs; do
  curl -fsS "$BASE/celular/$f" -o "$f" || { echo "Não baixei $f do PC ($BASE). A ponte do PC está ligada?"; exit 1; }
done
printf '{ "name": "lucky-celular", "private": true, "type": "module", "dependencies": { "ws": "^8.23.1" } }\n' > package.json
npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || { echo "Falhou o npm install."; exit 1; }

# inicia sozinha e religa se cair; o celular não dorme enquanto ela roda
cat > ~/lucky/iniciar.sh <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock 2>/dev/null
cd ~/lucky || exit 1
while true; do
  node lucky-phone-bridge.mjs
  echo "LUCKY: ponte parou, religando em 5 s..."
  sleep 5
done
EOF
chmod +x ~/lucky/iniciar.sh
mkdir -p ~/.termux/boot
printf '#!/data/data/com.termux/files/usr/bin/sh\nnohup ~/lucky/iniciar.sh > ~/lucky/ponte.log 2>&1 &\n' > ~/.termux/boot/lucky-cameras
chmod +x ~/.termux/boot/lucky-cameras

pkill -f lucky-phone-bridge 2>/dev/null
pkill -f lucky/iniciar.sh 2>/dev/null
nohup ~/lucky/iniciar.sh > ~/lucky/ponte.log 2>&1 &
sleep 4
if grep -q "porta 8767" ~/lucky/ponte.log; then
  echo "PRONTO! Ponte das câmeras ligada na porta 8767."
  echo "Agora no app Tailscale deste celular veja o endereço dele (100.x.x.x) e coloque no LUCKY: Câmeras > Configurações > Celular das câmeras."
else
  echo "Algo deu errado. Veja: tail ~/lucky/ponte.log"
fi
