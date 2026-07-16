"""
User business logic — CRUD, authentication, pagination.
No HTTP dependencies; operates on SQLAlchemy session only.
"""

from __future__ import annotations

from typing import Any

from extensions import db
from models.user import User


class UserService:
    """Encapsulates user-related business operations."""

    # ------------------------------------------------------------------
    # CRUD
    # ------------------------------------------------------------------

    @staticmethod
    def create_user(username: str, email: str, password: str) -> User:
        """Create a new user. Raises ValueError on duplicate."""
        if User.query.filter_by(username=username).first():
            raise ValueError(f"Username '{username}' already exists")
        if User.query.filter_by(email=email).first():
            raise ValueError(f"Email '{email}' already exists")

        user = User(username=username, email=email)
        user.set_password(password)
        db.session.add(user)
        db.session.commit()
        return user

    @staticmethod
    def get_user_by_id(user_id: int) -> User | None:
        """Fetch a user by primary key."""
        return db.session.get(User, user_id)

    @staticmethod
    def get_user_by_username(username: str) -> User | None:
        """Fetch a user by username."""
        return User.query.filter_by(username=username).first()

    @staticmethod
    def update_user(user: User, **kwargs: Any) -> User:
        """Update user fields. Validates uniqueness if username/email change."""
        new_username = kwargs.get("username")
        new_email = kwargs.get("email")

        if new_username and new_username != user.username:
            if User.query.filter_by(username=new_username).first():
                raise ValueError(f"Username '{new_username}' already exists")
            user.username = new_username

        if new_email and new_email != user.email:
            if User.query.filter_by(email=new_email).first():
                raise ValueError(f"Email '{new_email}' already exists")
            user.email = new_email

        if "password" in kwargs and kwargs["password"]:
            user.set_password(kwargs["password"])

        if "is_active" in kwargs:
            user.is_active = kwargs["is_active"]

        db.session.commit()
        return user

    @staticmethod
    def delete_user(user: User) -> None:
        """Delete a user from the database."""
        db.session.delete(user)
        db.session.commit()

    # ------------------------------------------------------------------
    # Authentication
    # ------------------------------------------------------------------

    @staticmethod
    def authenticate(username: str, password: str) -> User | None:
        """Verify credentials. Returns user on success, None on failure."""
        user = User.query.filter_by(username=username).first()
        if user and user.check_password(password):
            return user
        return None

    # ------------------------------------------------------------------
    # Listing / Pagination
    # ------------------------------------------------------------------

    @staticmethod
    def list_users(
        page: int = 1,
        per_page: int = 10,
        search: str | None = None,
        is_active: bool | None = None,
    ) -> tuple[list[User], int]:
        """
        Return (users, total) for the requested page.

        Optionally filter by a search term (matches username or email)
        and/or active status.
        """
        query = User.query

        if search:
            term = f"%{search}%"
            query = query.filter(
                db.or_(
                    User.username.ilike(term),
                    User.email.ilike(term),
                )
            )

        if is_active is not None:
            query = query.filter_by(is_active=is_active)

        query = query.order_by(User.created_at.desc())
        total = query.count()
        users = query.offset((page - 1) * per_page).limit(per_page).all()
        return users, total
