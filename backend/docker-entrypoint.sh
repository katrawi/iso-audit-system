#!/bin/sh
# نقطة تشغيل الحاوية: تهيئة قاعدة البيانات عند أول إقلاع ثم تشغيل الخادم.
set -e

DATA_DIR="${DATA_DIR:-$(pwd)}"
DB_FILE="$DATA_DIR/iso.db"

if [ ! -f "$DB_FILE" ]; then
  echo "[bootstrap] first run — creating database at $DATA_DIR"
  python seed.py
  # الحسابات تُنشأ بكلمة المرور الموحّدة القوية (UNIFIED_PASSWORD في seed.py)،
  # فلا حاجة لإلزام تغييرها عند أول دخول. لتشغيل الإلزام لاحقًا:
  #   UPDATE units SET must_change_password=1;
else
  echo "[bootstrap] existing database found at $DB_FILE"
fi

exec uvicorn main:app --host 0.0.0.0 --port "${PORT:-8100}"
