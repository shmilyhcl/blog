"""
User CRUD routes — admin-style endpoints for managing users.

Mounted at /api → endpoints live at /api/users, /api/users/<id>, etc.
All endpoints require a valid JWT.
"""

from flask import Blueprint, request, jsonify
from flask_jwt_extended import jwt_required

from app.extensions import db
from app.models.user import User

users_bp = Blueprint("users", __name__)


# ── GET /api/users ─────────────────────────────────────────────

@users_bp.route("/users", methods=["GET"])
@jwt_required()
def list_users():
    """Return all users with pagination."""
    page = request.args.get("page", 1, type=int)
    per_page = min(request.args.get("per_page", 20, type=int), 100)

    pagination = (
        User.query
        .order_by(User.created_at.desc())
        .paginate(page=page, per_page=per_page, error_out=False)
    )

    return jsonify(
        users=[u.to_dict() for u in pagination.items],
        total=pagination.total,
        page=pagination.page,
        pages=pagination.pages,
    ), 200


# ── GET /api/users/<id> ────────────────────────────────────────

@users_bp.route("/users/<int:user_id>", methods=["GET"])
@jwt_required()
def get_user(user_id: int):
    """Return a single user by ID."""
    user = db.session.get(User, user_id)
    if not user:
        return jsonify(error="User not found"), 404
    return jsonify(user=user.to_dict()), 200


# ── PUT /api/users/<id> ────────────────────────────────────────

@users_bp.route("/users/<int:user_id>", methods=["PUT"])
@jwt_required()
def update_user(user_id: int):
    """
    Update a user's username or email.
    Body: { "username": "...", "email": "..." }  (both optional)
    """
    user = db.session.get(User, user_id)
    if not user:
        return jsonify(error="User not found"), 404

    data = request.get_json(silent=True) or {}
    errors = []

    if "username" in data:
        new_name = data["username"].strip()
        if len(new_name) < 3:
            errors.append("username must be at least 3 characters")
        elif User.query.filter(User.username == new_name, User.id != user_id).first():
            errors.append("username already taken")
        else:
            user.username = new_name

    if "email" in data:
        new_email = data["email"].strip().lower()
        if "@" not in new_email:
            errors.append("valid email is required")
        elif User.query.filter(User.email == new_email, User.id != user_id).first():
            errors.append("email already registered")
        else:
            user.email = new_email

    if errors:
        return jsonify(error="Validation failed", details=errors), 400

    db.session.commit()
    return jsonify(user=user.to_dict()), 200


# ── DELETE /api/users/<id> ─────────────────────────────────────

@users_bp.route("/users/<int:user_id>", methods=["DELETE"])
@jwt_required()
def delete_user(user_id: int):
    """Permanently delete a user."""
    user = db.session.get(User, user_id)
    if not user:
        return jsonify(error="User not found"), 404

    db.session.delete(user)
    db.session.commit()
    return jsonify(message=f"User {user.username} deleted"), 200
