"""
JWT helper utilities.

Wraps flask-jwt-extended calls so route handlers stay clean.
If you later swap the JWT library, only this file needs to change.
"""

from flask_jwt_extended import create_access_token, create_refresh_token


def generate_tokens(user_id: int) -> dict:
    """
    Create an access + refresh token pair for the given user.

    Returns:
        { "access_token": "...", "refresh_token": "..." }
    """
    identity = str(user_id)
    return {
        "access_token": create_access_token(identity=identity),
        "refresh_token": create_refresh_token(identity=identity),
    }
