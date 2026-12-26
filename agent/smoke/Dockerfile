# Chromium and Cage as Debian 13 ships them, for the agent's smoke test.
# Build with agent/smoke as the context; mount the code at run time.
# Run with --privileged (tests only) so Chromium can set up its sandbox.
FROM debian:trixie

# grim and djpeg serve the test only: see the screen, and decode a screenshot.
RUN apt-get update \
  && apt-get install -y --no-install-recommends nodejs chromium chromium-sandbox cage dbus \
    grim libjpeg-turbo-progs \
  && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --shell /bin/bash kiosk \
  && install -d -o kiosk -g kiosk -m 0700 /run/user/kiosk

# No screen or input devices in a container: render in software, off screen.
ENV WLR_BACKENDS=headless \
  WLR_LIBINPUT_NO_DEVICES=1 \
  WLR_RENDERER=pixman \
  XDG_RUNTIME_DIR=/run/user/kiosk

USER kiosk
WORKDIR /home/kiosk
