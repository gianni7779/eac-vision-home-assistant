FROM ghcr.io/home-assistant/base:3.24

RUN apk add --no-cache python3 py3-mutagen
COPY server.py /opt/eac-music/server.py
COPY web/ /opt/eac-music/web/
COPY run.sh /run.sh
RUN chmod 755 /run.sh
CMD ["/run.sh"]
