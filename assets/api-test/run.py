#!/usr/bin/env python3
"""
Entry point — start the server with:  python run.py

Reads FLASK_ENV (default 'development') to pick the config class.
"""

from app import create_app

import os

env = os.environ.get("FLASK_ENV", "development")
app = create_app(env)

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port, debug=(env == "development"))
