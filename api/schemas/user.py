"""
Marshmallow schemas for User serialization and request validation.
"""

from marshmallow import Schema, fields, validate, post_load, ValidationError


class UserCreateSchema(Schema):
    """Schema for creating a new user (register)."""

    username = fields.String(
        required=True,
        validate=validate.Length(min=3, max=80),
    )
    email = fields.Email(required=True)
    password = fields.String(
        required=True,
        validate=validate.Length(min=6, max=128),
        load_only=True,
    )

    @post_load
    def make_user(self, data, **kwargs):
        """Return a clean dict after validation."""
        return data


class UserUpdateSchema(Schema):
    """Schema for updating a user — all fields optional."""

    username = fields.String(validate=validate.Length(min=3, max=80))
    email = fields.Email()
    password = fields.String(validate=validate.Length(min=6, max=128), load_only=True)
    is_active = fields.Boolean()


class UserResponseSchema(Schema):
    """Schema for serializing a user in responses."""

    id = fields.Integer(dump_only=True)
    username = fields.String(dump_only=True)
    email = fields.String(dump_only=True)
    is_active = fields.Boolean(dump_only=True)
    created_at = fields.DateTime(dump_only=True)
    updated_at = fields.DateTime(dump_only=True)


class LoginSchema(Schema):
    """Schema for login request."""

    username = fields.String(required=True)
    password = fields.String(required=True, load_only=True)
