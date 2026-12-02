#!/command/with-contenv bashio
set -e
mkdir -p /media/eac_cast_music
exec python3 /opt/eac-music/server.py
