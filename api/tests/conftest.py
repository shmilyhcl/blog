"""
Pytest fixtures for the user management API tests.
"""

import pytest

from app import create_app
from extensions import db


@pytest.fixture
def app():
    """Create a test application with an in-memory database."""
    app = create_app("testing")
    yield app


@pytest.fixture
def client(app):
    """A test client with an active application context."""
    return app.test_client()


@pytest.fixture
def runner(app):
    """A CLI test runner."""
    return app.test_cli_runner()


@pytest.fixture
def auth_client(app):
    """A test client with a valid JWT access token."""
    with app.test_client() as client:
        # Register a user and get tokens
        resp = client.post(
            "/api/v1/auth/register",
            json={
                "username": "testuser",
                "email": "test@example.com",
                "password": "password123",
            },
        )
        assert resp.status_code == 201
        data = resp.get_json()
        access_token = data["access_token"]

        # Create a new client with auth header
        from flask.testing import FlaskClient

        authed = FlaskClient(app)
        authed.environ = {}
        authed.headers = {"Authorization": f"Bearer {access_token}"}
        # Store token for manual header injection
        authed._access_token = access_token
        yield authed


@pytest.fixture
def sample_users(app):
    """Create a handful of users for listing/filter tests."""
    with app.app_context():
        from services.user_service import UserService

        users = []
        test_data = [
            ("alice", "alice@example.com", "pass1234"),
            ("bob", "bob@example.com", "pass1234"),
            ("charlie", "charlie@example.com", "pass1234"),
            ("diana", "diana@example.com", "pass1234"),
            ("eve", "eve@example.com", "pass1234"),
        ]
        for username, email, password in test_data:
            user = UserService.create_user(username, email, password)
            users.append(user)

        return users
