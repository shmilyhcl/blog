"""
User management routes — CRUD + paginated listing.
"""

from flask import Blueprint, request, jsonify
from flask_jwt_extended import jwt_required

from models.user import User
from schemas.user import UserCreateSchema, UserUpdateSchema, UserResponseSchema
from services.user_service import UserService
from extensions import db

users_bp = Blueprint("users", __name__, url_prefix="/api/v1/users")

create_schema = UserCreateSchema()
update_schema = UserUpdateSchema()
response_schema = UserResponseSchema()
many_response_schema = UserResponseSchema(many=True)


@users_bp.route("", methods=["GET"])
@jwt_required()
def list_users():
    """List users with pagination, search, and active filter."""
    page = request.args.get("page", 1, type=int)
    per_page = request.args.get("per_page", 10, type=int)
    search = request.args.get("search", type=str)
    is_active = request.args.get("is_active", type=str)

    if page < 1:
        page = 1
    if per_page < 1 or per_page > 100:
        per_page = 10

    active_filter = None
    if is_active is not None:
        active_filter = is_active.lower() == "true"

    users, total = UserService.list_users(
        page=page, per_page=per_page, search=search, is_active=active_filter
    )

    return jsonify(
        {
            "users": many_response_schema.dump(users),
            "total": total,
            "page": page,
            "per_page": per_page,
        }
    )


@users_bp.route("/<int:user_id>", methods=["GET"])
@jwt_required()
def get_user(user_id: int):
    """Get a single user by ID."""
    user = UserService.get_user_by_id(user_id)
    if user is None:
        return jsonify({"error": "User not found"}), 404
    return jsonify({"user": response_schema.dump(user)})


@users_bp.route("", methods=["POST"])
@jwt_required()
def create_user():
    """Create a new user (admin action)."""
    payload = request.get_json(silent=True)
    if not payload:
        return jsonify({"error": "Request body must be JSON"}), 400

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

    return jsonify({"user": response_schema.dump(user)}), 201


@users_bp.route("/<int:user_id>", methods=["PUT"])
@jwt_required()
def update_user(user_id: int):
    """Update an existing user."""
    user = UserService.get_user_by_id(user_id)
    if user is None:
        return jsonify({"error": "User not found"}), 404

    payload = request.get_json(silent=True)
    if not payload:
        return jsonify({"error": "Request body must be JSON"}), 400

    try:
        data = update_schema.load(payload)
    except Exception as exc:
        return jsonify({"error": str(exc.messages)}), 400

    try:
        user = UserService.update_user(user, **data)
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 409

    return jsonify({"user": response_schema.dump(user)})


@users_bp.route("/<int:user_id>", methods=["DELETE"])
@jwt_required()
def delete_user(user_id: int):
    """Delete a user."""
    user = UserService.get_user_by_id(user_id)
    if user is None:
        return jsonify({"error": "User not found"}), 404

    UserService.delete_user(user)
    return jsonify({"message": "User deleted"}), 200
