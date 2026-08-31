"""The built web client, for deployments that run everything in one container.

In development Vite serves the client and proxies /api here instead.
"""

from starlette.datastructures import MutableHeaders
from starlette.exceptions import HTTPException
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send
from starlette.websockets import WebSocketClose

# An unknown path below these is a 404. Any other one is a route of the client, so gets the page.
NOT_PAGES = ("api", "health", "assets")
# Vite puts a hash of the content in these file names, so a changed file has a new name
IMMUTABLE_PREFIX = "assets/"

SECURITY_HEADERS = {
    # Everything comes from this origin. Recorded and spoken answers play from blob URLs.
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; "
        "base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    ),
    "Permissions-Policy": "camera=(self), geolocation=(), microphone=(self)",
    "Referrer-Policy": "same-origin",
    "Strict-Transport-Security": "max-age=31536000",
    "X-Content-Type-Options": "nosniff",
}


class SecurityHeaders:
    """Adds the headers above to every response, errors included."""

    def __init__(self, app: ASGIApp) -> None:
        self._app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message).update(SECURITY_HEADERS)
            await send(message)

        await self._app(scope, receive, send_with_headers)


class SinglePageApp(StaticFiles):
    """Serves the build. Any other path is one of the client's own routes, so gets index.html."""

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":  # a socket to a path the API does not have
            await WebSocketClose()(scope, receive, send)
            return
        await super().__call__(scope, receive, send)

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await self._find(path, scope)
        fixed = path.startswith(IMMUTABLE_PREFIX)
        response.headers["Cache-Control"] = "max-age=31536000, immutable" if fixed else "no-cache"
        return response

    async def _find(self, path: str, scope: Scope) -> Response:
        try:
            return await super().get_response(path, scope)
        except HTTPException as exc:
            if exc.status_code != 404 or path.split("/")[0] in NOT_PAGES:
                raise
            return await super().get_response("index.html", scope)
