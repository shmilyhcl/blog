"""
Flask extensions — lazy-initialized.

Each extension is instantiated *without* an app, then bound later
inside create_app() via ext.init_app(app).  This breaks circular
imports between models (which need db) and the app factory (which
needs extensions).
"""

from flask_sqlalchemy import SQLAlchemy
from flask_bcrypt import Bcrypt
from flask_jwt_extended import JWTManager

db = SQLAlchemy()
bcrypt = Bcrypt()
jwt_manager = JWTManager()
