"""
User model — the central entity for authentication.

Maps to a `users` table.  Passwords are never stored in plaintext;
they are hashed with BCrypt before persisting.
"""

from datetime import datetime, timezone
from app.extensions import db, bcrypt


class User(db.Model):
    __tablename__ = "users"

    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), unique=True, nullable=False, index=True)
    email = db.Column(db.String(120), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(128), nullable=False)
    created_at = db.Column(
        db.DateTime,
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    def __repr__(self) -> str:
        return f"<User {self.username}>"

    # ── Password helpers ──────────────────────────────────────

    def set_password(self, password: str) -> None:
        """Hash *password* with BCrypt and store it."""
        self.password_hash = bcrypt.generate_password_hash(password).decode("utf-8")

    def check_password(self, password: str) -> bool:
        """Return True if *password* matches the stored hash."""
        return bcrypt.check_password_hash(self.password_hash, password)

    # ── Serialization ─────────────────────────────────────────

    def to_dict(self) -> dict:
        """JSON-safe representation — never leaks the password hash."""
        return {
            "id": self.id,
            "username": self.username,
            "email": self.email,
            "created_at": self.created_at.isoformat(),
        }
