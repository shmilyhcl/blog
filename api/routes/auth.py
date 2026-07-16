"""
Authentication routes — register, login, token refresh.
"""

from flask import Blueprint, request, jsonify
from flask_jwt_extended import create_access_token, create_refresh_token, jwt_required, get_jwt_identity

from extensions import db
from models.user import User
from schemas.user import UserCreateSchema, LoginSchema, UserResponseSchema
from services.user_service import UserService

auth_bp = Blueprint("auth", __name__, url_prefix="/api/v1/auth")

create_schema = UserCreateSchema()
login_schema = LoginSchema()
response_schema = UserResponseSchema()


@auth_bp.route("/register", methods=["POST"])
def register():
    """Register a new user and return access + refresh tokens."""
    payload = request.get_json(silent=True)
    if not payload:
        return jsonify({"error": "Request body must be JSON"}), 400

    # Validate input
    try:
        data = create_schema.load(payload)
    except Exception as exc:
        return jsonify({"error": str(exc.messages)}), 400

    try:
        user = UserService.create_user(
            username=data["username"],
            email=data["email"],
            password=data["password"],
        )
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 409

    access_token = create_access_token(identity=str(user.id))
    refresh_token = create_refresh_token(identity=str(user.id))

    return (
        jsonify(
            {
                "user": response_schema.dump(user),
                "access_token": access_token,
                "refresh_token": refresh_token,
            }
        ),
        201,
    )


@auth_bp.route("/login", methods=["POST"])
def login():
    """Authenticate and return JWT tokens."""
    payload = request.get_json(silent=True)
    if not payload:
        return jsonify({"error": "Request body must be JSON"}), 400

    try:
        data = login_schema.load(payload)
    except Exception as exc:
        return jsonify({"error": str(exc.messages)}), 400

    user = UserService.authenticate(data["username"], data["password"])
    if user is None:
        return jsonify({"error": "Invalid username or password"}), 401

    if not user.is_active:
        return jsonify({"error": "Account is deactivated"}), 403

    access_token = create_access_token(identity=str(user.id))
    refresh_token = create_refresh_token(identity=str(user.id))

    return jsonify(
        {
            "user": response_schema.dump(user),
            "access_token": access_token,
            "refresh_token": refresh_token,
        }
    )


@auth_bp.route("/refresh", methods=["POST"])
@jwt_required(refresh=True)
def refresh():
    """Exchange a valid refresh token for a new access token."""
    identity = get_jwt_identity()
    new_access_token = create_access_token(identity=identity)
    return jsonify({"access_token": new_access_token})
