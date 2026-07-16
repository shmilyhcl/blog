"""
Flask application factory.
"""

from __future__ import annotations

import os

from flask import Flask

from config import config_map
from extensions import db, migrate, jwt, cors
from middleware.error_handlers import register_error_handlers
from routes import register_blueprints


def create_app(config_name: str | None = None) -> Flask:
    """
    Application factory — creates and configures the Flask app.

    Args:
        config_name: One of 'development', 'production', 'testing'.
                     Defaults to the FLASK_ENV environment variable or 'default'.
    """
    if config_name is None:
        config_name = os.environ.get("FLASK_ENV", "default")

    app = Flask(__name__)

    # Load configuration
    app.config.from_object(config_map[config_name])

    # Initialize extensions
    db.init_app(app)
    migrate.init_app(app, db)
    jwt.init_app(app)
    cors.init_app(app)

    # Register blueprints
    register_blueprints(app)

    # Register global error handlers
    register_error_handlers(app)

    # Health check endpoint
    @app.route("/health", methods=["GET"])
    def health():
        return {"status": "ok"}

    # Create tables on first request (useful for dev; use Flask-Migrate in prod)
    with app.app_context():
        db.create_all()

    return app
