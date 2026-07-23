"""
Auth routes — registration, login, and profile retrieval.

No url_prefix → endpoints live at /register, /login, /profile.
"""

from flask import Blueprint, request, jsonify
from flask_jwt_extended import create_access_token, jwt_required, get_jwt_identity

from app.extensions import db
from app.models.user import User

auth_bp = Blueprint("auth", __name__)


# ── POST /register ─────────────────────────────────────────────

@auth_bp.route("/register", methods=["POST"])
def register():
    """
    Create a new user.
    Body: { "username": "...", "email": "...", "password": "..." }
    """
    data = request.get_json(silent=True) or {}

    username = (data.get("username") or "").strip()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""

    # ── Validation ────────────────────────────────────────────
    errors = []
    if len(username) < 3:
        errors.append("username must be at least 3 characters")
    if "@" not in email:
        errors.append("valid email is required")
    if len(password) < 8:
        errors.append("password must be at least 8 characters")
    if errors:
        return jsonify(error="Validation failed", details=errors), 400

    # ── Uniqueness ────────────────────────────────────────────
    if User.query.filter_by(username=username).first():
        return jsonify(error="Username already taken"), 409
    if User.query.filter_by(email=email).first():
        return jsonify(error="Email already registered"), 409

    # ── Persist ───────────────────────────────────────────────
    user = User(username=username, email=email)
    user.set_password(password)

    db.session.add(user)
    db.session.commit()

    token = create_access_token(identity=str(user.id))
    return jsonify(user=user.to_dict(), access_token=token), 201


# ── POST /login ────────────────────────────────────────────────

@auth_bp.route("/login", methods=["POST"])
def login():
    """
    Authenticate.
    Body: { "identity": "username or email", "password": "..." }
    """
    data = request.get_json(silent=True) or {}
    identity = (data.get("identity") or "").strip()
    password = data.get("password") or ""

    if not identity or not password:
        return jsonify(error="identity and password are required"), 400

    user = User.query.filter(
        (User.username == identity) | (User.email == identity.lower())
    ).first()

    if user is None or not user.check_password(password):
        return jsonify(error="Invalid credentials"), 401

    token = create_access_token(identity=str(user.id))
    return jsonify(user=user.to_dict(), access_token=token), 200


# ── GET /profile ───────────────────────────────────────────────

@auth_bp.route("/profile", methods=["GET"])
@jwt_required()
def profile():
    """Return the authenticated user's profile."""
    user_id = int(get_jwt_identity())
    user = db.session.get(User, user_id)
    if not user:
        return jsonify(error="User not found"), 404
    return jsonify(user=user.to_dict()), 200
