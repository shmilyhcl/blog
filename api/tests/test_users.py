"""
Tests for user management endpoints: CRUD + listing.
"""

import pytest


def _get_token(client):
    """Helper: register a user and return an access token."""
    resp = client.post(
        "/api/v1/auth/register",
        json={"username": "admin", "email": "admin@example.com", "password": "adminpass"},
    )
    return resp.get_json()["access_token"]


def _auth_headers(client):
    """Helper: return dict with Authorization header."""
    token = _get_token(client)
    return {"Authorization": f"Bearer {token}"}


class TestListUsers:
    """GET /api/v1/users"""

    def test_list_requires_auth(self, client):
        resp = client.get("/api/v1/users")
        assert resp.status_code == 401

    def test_list_returns_users(self, client, sample_users):
        resp = client.get("/api/v1/users", headers=_auth_headers(client))
        assert resp.status_code == 200
        data = resp.get_json()
        assert "users" in data
        assert "total" in data
        assert data["total"] >= 5  # 5 from sample_users + 1 from auth user

    def test_list_pagination(self, client, sample_users):
        resp = client.get("/api/v1/users?page=1&per_page=2", headers=_auth_headers(client))
        data = resp.get_json()
        assert len(data["users"]) == 2
        assert data["page"] == 1
        assert data["per_page"] == 2

    def test_list_search(self, client, sample_users):
        resp = client.get("/api/v1/users?search=alice", headers=_auth_headers(client))
        data = resp.get_json()
        assert data["total"] >= 1
        usernames = [u["username"] for u in data["users"]]
        assert "alice" in usernames

    def test_list_filter_active(self, client, sample_users):
        """Deactivate one user, then filter."""
        from extensions import db
        from models.user import User

        with client.application.app_context():
            user = User.query.filter_by(username="eve").first()
            user.is_active = False
            db.session.commit()

        resp = client.get("/api/v1/users?is_active=true", headers=_auth_headers(client))
        data = resp.get_json()
        usernames = [u["username"] for u in data["users"]]
        assert "eve" not in usernames


class TestGetUser:
    """GET /api/v1/users/<id>"""

    def test_get_existing_user(self, client):
        token = _get_token(client)
        # Get own user info from register response
        # Instead, list users to get the ID
        list_resp = client.get("/api/v1/users", headers={"Authorization": f"Bearer {token}"})
        user_id = list_resp.get_json()["users"][0]["id"]

        resp = client.get(f"/api/v1/users/{user_id}", headers={"Authorization": f"Bearer {token}"})
        assert resp.status_code == 200
        assert resp.get_json()["user"]["id"] == user_id

    def test_get_nonexistent_user(self, client):
        resp = client.get("/api/v1/users/99999", headers=_auth_headers(client))
        assert resp.status_code == 404


class TestCreateUser:
    """POST /api/v1/users"""

    def test_create_user(self, client):
        resp = client.post(
            "/api/v1/users",
            json={"username": "newuser", "email": "new@example.com", "password": "newpass123"},
            headers=_auth_headers(client),
        )
        assert resp.status_code == 201
        data = resp.get_json()
        assert data["user"]["username"] == "newuser"

    def test_create_duplicate_user(self, client):
        headers = _auth_headers(client)
        client.post("/api/v1/users", json={"username": "dup", "email": "dup@example.com", "password": "pass1234"}, headers=headers)
        resp = client.post("/api/v1/users", json={"username": "dup", "email": "dup2@example.com", "password": "pass1234"}, headers=headers)
        assert resp.status_code == 409


class TestUpdateUser:
    """PUT /api/v1/users/<id>"""

    def test_update_username(self, client):
        token = _get_token(client)
        list_resp = client.get("/api/v1/users", headers={"Authorization": f"Bearer {token}"})
        user_id = list_resp.get_json()["users"][0]["id"]

        resp = client.put(
            f"/api/v1/users/{user_id}",
            json={"username": "renamed"},
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 200
        assert resp.get_json()["user"]["username"] == "renamed"

    def test_update_nonexistent(self, client):
        resp = client.put(
            "/api/v1/users/99999",
            json={"username": "ghost"},
            headers=_auth_headers(client),
        )
        assert resp.status_code == 404


class TestDeleteUser:
    """DELETE /api/v1/users/<id>"""

    def test_delete_user(self, client):
        token = _get_token(client)
        list_resp = client.get("/api/v1/users", headers={"Authorization": f"Bearer {token}"})
        user_id = list_resp.get_json()["users"][-1]["id"]

        resp = client.delete(f"/api/v1/users/{user_id}", headers={"Authorization": f"Bearer {token}"})
        assert resp.status_code == 200

        # Verify it's gone
        resp = client.get(f"/api/v1/users/{user_id}", headers={"Authorization": f"Bearer {token}"})
        assert resp.status_code == 404

    def test_delete_nonexistent(self, client):
        resp = client.delete("/api/v1/users/99999", headers=_auth_headers(client))
        assert resp.status_code == 404


class TestHealthCheck:
    """GET /health"""

    def test_health(self, client):
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.get_json()["status"] == "ok"
