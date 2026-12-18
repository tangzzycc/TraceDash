"""FastAPI server, OTLP receiver, streaming proxy, and WebSocket hub."""

from tracedash.server.app import create_app

__all__ = ["create_app"]
