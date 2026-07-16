"""
Tests for authentication endpoints: register, login, refresh.
"""

import pytest


class TestRegister:
    """POST /api/v1/auth/register"""

    def test_register_success(self, client):
        resp = client.post(
            "/api/v1/auth/register",
            json={
                "username": "alice",
                "email": "alice@example.com",
                "password": "securepass",
            },
        )
        assert resp.status_code == 201
        data = resp.get_json()
        assert "access_token" in data
        assert "refresh_token" in data
        assert data["user"]["username"] == "alice"
        assert data["user"]["email"] == "alice@example.com"
        assert "password_hash" not in data["user"]

    def test_register_duplicate_username(self, client):
        """Second registration with same username should fail with 409."""
        payload = {
            "username": "bob",
            "email": "bob@example.com",
            "password": "securepass",
        }
        client.post("/api/v1/auth/register", json=payload)
        resp = client.post("/api/v1/auth/register", json=payload)
        assert resp.status_code == 409

    def test_register_duplicate_email(self, client):
        """Second registration with same email should fail with 409."""
        client.post(
            "/api/v1/auth/register",
            json={"username": "charlie", "email": "shared@example.com", "password": "pass1234"},
        )
        resp = client.post(
            "/api/v1/auth/register",
            json={"username": "charlie2", "email": "shared@example.com", "password": "pass1234"},
        )
        assert resp.status_code == 409

    def test_register_short_password(self, client):
        resp = client.post(
            "/api/v1/auth/register",
            json={"username": "short", "email": "short@example.com", "password": "123"},
        )
        assert resp.status_code == 400

    def test_register_missing_fields(self, client):
        resp = client.post("/api/v1/auth/register", json={"username": "nope"})
        assert resp.status_code == 400

    def test_register_invalid_email(self, client):
        resp = client.post(
            "/api/v1/auth/register",
            json={"username": "bademail", "email": "not-an-email", "password": "pass1234"},
        )
        assert resp.status_code == 400


class TestLogin:
    """POST /api/v1/auth/login"""

    @pytest.fixture
    def registered_user(self, client):
        client.post(
            "/api/v1/auth/register",
            json={
                "username": "loginuser",
                "email": "login@example.com",
                "password": "loginpass123",
            },
        )

    def test_login_success(self, client, registered_user):
        resp = client.post(
            "/api/v1/auth/login",
            json={"username": "loginuser", "password": "loginpass123"},
        )
        assert resp.status_code == 200
        data = resp.get_json()
        assert "access_token" in data
        assert "refresh_token" in data

    def test_login_wrong_password(self, client, registered_user):
        resp = client.post(
            "/api/v1/auth/login",
            json={"username": "loginuser", "password": "wrongpassword"},
        )
        assert resp.status_code == 401

    def test_login_nonexistent_user(self, client):
        resp = client.post(
            "/api/v1/auth/login",
            json={"username": "ghost", "password": "anypass"},
        )
        assert resp.status_code == 401

    def test_login_deactivated_user(self, client):
        """Deactivated users should get 403."""
        from extensions import db
        from models.user import User

        client.post(
            "/api/v1/auth/register",
            json={"username": "inactive", "email": "inactive@example.com", "password": "pass1234"},
        )
        with client.application.app_context():
            user = User.query.filter_by(username="inactive").first()
            user.is_active = False
            db.session.commit()

        resp = client.post(
            "/api/v1/auth/login",
            json={"username": "inactive", "password": "pass1234"},
        )
        assert resp.status_code == 403


class TestRefresh:
    """POST /api/v1/auth/refresh"""

    def test_refresh_success(self, client):
        # Register and capture refresh token
        resp = client.post(
            "/api/v1/auth/register",
            json={"username": "refresher", "email": "ref@example.com", "password": "pass1234"},
        )
        refresh_token = resp.get_json()["refresh_token"]

        resp = client.post(
            "/api/v1/auth/refresh",
            headers={"Authorization": f"Bearer {refresh_token}"},
        )
        assert resp.status_code == 200
        assert "access_token" in resp.get_json()

    def test_refresh_with_access_token_fails(self, client):
        """Using an access token (not refresh) on /refresh should fail."""
        resp = client.post(
            "/api/v1/auth/register",
            json={"username": "wrongtoken", "email": "wt@example.com", "password": "pass1234"},
        )
        access_token = resp.get_json()["access_token"]

        resp = client.post(
            "/api/v1/auth/refresh",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        assert resp.status_code == 422
