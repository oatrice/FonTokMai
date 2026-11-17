import sys
# Python 3.14 compatibility: google._upb._message C-extension raises TypeError with custom tp_new
if sys.version_info >= (3, 14):
    sys.modules["google._upb._message"] = None

import os

# Set environment variables for tests BEFORE any app modules are imported
os.environ["DATABASE_URL"] = "sqlite+aiosqlite:///:memory:"
os.environ["FORCE_GCP_REAL_DATA"] = "false"
