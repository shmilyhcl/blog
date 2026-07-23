"""
Application factory.

create_app() wires config → extensions → blueprints → error handlers,
then returns a ready-to-run Flask app.
"""

from flask import Flask, jsonify
from config import config_by_name
from app.extensions import db, bcrypt, jwt_manager


def create_app(config_name: str = "development") -> Flask:
    """
    Build and return a fully-configured Flask application.

    Order of operations:
      1. Create Flask instance & load config
      2. Initialize extensions (db, bcrypt, jwt)
      3. Register blueprints
      4. Create DB tables (dev convenience; use Flask-Migrate in prod)
      5. Register error handlers
    """
    app = Flask(__name__)
    app.config.from_object(config_by_name[config_name])

    # ── Bind extensions ───────────────────────────────────────
    db.init_app(app)
    bcrypt.init_app(app)
    jwt_manager.init_app(app)

    # ── Register blueprints ───────────────────────────────────
    from app.routes.auth import auth_bp
    from app.routes.users import users_bp

    app.register_blueprint(auth_bp)
    app.register_blueprint(users_bp, url_prefix="/api")

    # ── Create tables ─────────────────────────────────────────
    with app.app_context():
        db.create_all()

    # ── Health check ──────────────────────────────────────────
    @app.route("/api/health")
    def health():
        return jsonify(status="ok")

    # ── Error handlers ────────────────────────────────────────
    @app.errorhandler(400)
    def bad_request(e):
        return jsonify(error="Bad request", details=str(e)), 400

    @app.errorhandler(404)
    def not_found(e):
        return jsonify(error="Resource not found"), 404

    @app.errorhandler(422)
    def unprocessable(e):
        return jsonify(error="Validation failed", details=str(e)), 422

    @app.errorhandler(500)
    def internal_error(e):
        return jsonify(error="Internal server error"), 500

    return app
