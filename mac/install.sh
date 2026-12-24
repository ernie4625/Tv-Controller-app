#!/bin/bash
# Installs CouchPilot on this Mac, so iPhones at home can use it as a Fire TV remote.
# Run it again to update; it keeps your TV and your app buttons.
#   bash install.sh             install or update
#   bash install.sh uninstall   remove everything
set -euo pipefail

LABEL="com.ernie4625.couchpilot"
PORT=8055
NODE_VERSION="v22.24.0"
SHA_ARM64="3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b"
SHA_X64="c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741"

HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$HOME/Library/Application Support/CouchPilot"
PLIST="/Library/LaunchDaemons/$LABEL.plist"

stop() { echo; echo "$1" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || stop "This installer is for a Mac."
[ "$(id -u)" -ne 0 ] || stop "Please run it without sudo. It asks for your password when it needs it."

if [ "${1:-}" = "uninstall" ]; then
  echo "Removing CouchPilot. The Mac may ask for your login password (nothing shows while you type)."
  sudo launchctl bootout "system/$LABEL" 2>/dev/null || true
  sudo rm -f "$PLIST"
  rm -rf "$APP"
  echo "Done. CouchPilot is gone from this Mac."
  exit 0
fi

[ -f "$HERE/couchpilot.js" ] && [ -f "$HERE/web/index.html" ] ||
  stop "Some files are missing. Keep install.sh inside the CouchPilot folder it came in."

echo "Installing CouchPilot..."
mkdir -p "$APP"
chmod 700 "$APP"

if [ "$("$APP/node" --version 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  case "$(uname -m)" in
    arm64) ARCH="arm64"; SHA="$SHA_ARM64" ;;
    x86_64) ARCH="x64"; SHA="$SHA_X64" ;;
    *) stop "This type of Mac isn't supported." ;;
  esac
  echo "Downloading Node.js, which runs CouchPilot (about 50 MB)..."
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  NAME="node-$NODE_VERSION-darwin-$ARCH"
  curl -fL --progress-bar -o "$TMP/node.tar.gz" "https://nodejs.org/dist/$NODE_VERSION/$NAME.tar.gz" ||
    stop "The download failed. Check the internet connection and run this again."
  echo "$SHA  $TMP/node.tar.gz" | shasum -a 256 -c - >/dev/null ||
    stop "The download was damaged, so nothing was installed. Please run this again."
  tar -xzf "$TMP/node.tar.gz" -C "$TMP" "$NAME/bin/node"
  mv -f "$TMP/$NAME/bin/node" "$APP/node"
fi

echo "The Mac may now ask for your login password (nothing shows while you type)."
echo "It is needed so CouchPilot starts by itself whenever the Mac does."
sudo -v || stop "CouchPilot needs your password to finish. Run this again when you're ready."

# Stop the old copy before replacing its files.
if sudo launchctl bootout "system/$LABEL" 2>/dev/null; then sleep 2; fi
rm -rf "$APP/web"
cp -R "$HERE/web" "$APP/web"
cp "$HERE/couchpilot.js" "$APP/couchpilot.js"
rm -f "$APP/error.log"

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
# A system service that runs as you, not as root. macOS lets services reach the home network
# without a permission prompt that nobody would be there to see.
sudo tee "$PLIST" >/dev/null <<PLIST_END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>UserName</key><string>$(xml "$(id -un)")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$APP/node")</string>
    <string>$(xml "$APP/couchpilot.js")</string>
  </array>
  <key>WorkingDirectory</key><string>$(xml "$APP")</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardErrorPath</key><string>$(xml "$APP/error.log")</string>
</dict>
</plist>
PLIST_END
sudo chown root:wheel "$PLIST"
sudo chmod 644 "$PLIST"
sudo launchctl bootstrap system "$PLIST" || stop "The Mac refused to start CouchPilot. Restart the Mac and run this again."

for _ in $(seq 1 20); do
  if [ "$(curl -fs --max-time 2 "http://localhost:$PORT/health" || true)" = "couchpilot" ]; then
    echo
    echo "CouchPilot is running. A page with a code for your iPhones is opening now."
    echo "To see that page again later: http://localhost:$PORT/setup"
    echo "CouchPilot keeps this Mac from sleeping when idle. The screen can still turn off."
    if fdesetup status 2>/dev/null | grep -q "FileVault is On"; then
      echo "This Mac's disk is encrypted (FileVault). After a restart or power cut, type your password"
      echo "on the Mac once; the remote works again after that."
    fi
    open "http://localhost:$PORT/setup"
    exit 0
  fi
  sleep 1
done
echo
if tail -n 20 "$APP/error.log" 2>/dev/null | grep -q EADDRINUSE; then
  stop "Another program on this Mac is using CouchPilot's place (port $PORT). Restart the Mac and run this again."
fi
tail -n 5 "$APP/error.log" 2>/dev/null || true
stop "CouchPilot was installed but isn't answering. Take a photo of this window and show it to Claude."
