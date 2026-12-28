#!/bin/bash
# Turns Keys.java into src/firetv/keys-program.ts. Only needed after changing Keys.java. Needs Java.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Google's own Android compiler, checked against a known fingerprint.
curl -fsS -o "$work/r8.jar" https://storage.googleapis.com/r8-releases/raw/8.5.35/r8lib.jar
echo "4733945987ee0a840fafc34080b135259e01678412e07212b23f706334290294  $work/r8.jar" | sha256sum -c --quiet
mkdir "$work/classes" "$work/out"
javac --release 8 -Xlint:-options -g:none -d "$work/classes" Keys.java $(find android -name '*.java')
java -cp "$work/r8.jar" com.android.tools.r8.D8 --release --min-api 22 \
  --classpath "$work/classes" --output "$work/out/keys.jar" "$work/classes/couchpilot/Keys.class"
{
  echo '/** The compiled cube/Keys.java, made by cube/build.sh. Do not edit. */'
  echo 'export const KEYS_PROGRAM ='
  echo "  '$(base64 -w0 "$work/out/keys.jar")';"
} > ../src/firetv/keys-program.ts
