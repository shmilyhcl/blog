"""
Global error handlers — ensure all errors return consistent JSON responses.
"""

from flask import jsonify
from werkzeug.exceptions import HTTPException


def register_error_handlers(app):
    """Attach error handlers to the Flask app."""

    @app.errorhandler(400)
    def bad_request(error):
        return jsonify({"error": "Bad request"}), 400

    @app.errorhandler(404)
    def not_found(error):
        return jsonify({"error": "Resource not found"}), 404

    @app.errorhandler(405)
    def method_not_allowed(error):
        return jsonify({"error": "Method not allowed"}), 405

    @app.errorhandler(409)
    def conflict(error):
        return jsonify({"error": "Conflict — resource already exists"}), 409

    @app.errorhandler(422)
    def unprocessable(error):
        return jsonify({"error": "Unprocessable entity"}), 422

    @app.errorhandler(HTTPException)
    def handle_http_exception(error):
        """Catch-all for any unhandled HTTPException."""
        return jsonify({"error": error.description}), error.code

    @app.errorhandler(Exception)
    def handle_internal_error(error):
        """Catch-all for unexpected errors — return 500 without leaking details."""
        app.logger.exception("Unhandled exception: %s", error)
        return jsonify({"error": "Internal server error"}), 500
