"""
Flask extension instances — initialized here, attached to app in create_app().
"""

from flask_sqlalchemy import SQLAlchemy
from flask_migrate import Migrate
from flask_jwt_extended import JWTManager
from flask_cors import CORS
from marshmallow_sqlalchemy import SQLAlchemyAutoSchema

db = SQLAlchemy()
migrate = Migrate()
jwt = JWTManager()
cors = CORS()
