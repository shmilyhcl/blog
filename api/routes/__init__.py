"""
Blueprint aggregator — all route modules registered here.
"""

from routes.auth import auth_bp
from routes.users import users_bp


def register_blueprints(app):
    """Register all API blueprints on the Flask app."""
    app.register_blueprint(auth_bp)
    app.register_blueprint(users_bp)
