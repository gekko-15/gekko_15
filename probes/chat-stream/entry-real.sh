#!/bin/sh
# コンテナの中で、STS と IdP の代わりを起こしてから、本物のランチャーを起こす（L4）。
node /probe/stubs.mjs &
exec /opt/launcher/bin/python /opt/launcher/launcher.py
