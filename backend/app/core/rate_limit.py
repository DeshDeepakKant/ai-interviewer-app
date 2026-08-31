"""Fixed-window request limits, counted in Redis so that they hold across processes."""

import logging
from collections.abc import Awaitable, Callable
from ipaddress import IPv6Address, ip_address, ip_network

from fastapi import HTTPException, Request, status
from redis.asyncio import Redis
from redis.exceptions import RedisError

logger = logging.getLogger(__name__)


async def check_limit(redis: Redis, name: str, who: str, limit: int, window_s: int) -> None:
    key = f"rate:{name}:{who}"
    try:
        async with redis.pipeline(transaction=True) as pipe:
            # Creating the counter with its expiry in one step means it can never outlive it
            pipe.set(key, 0, ex=window_s, nx=True)
            pipe.incr(key)
            pipe.ttl(key)
            _, used, retry_after = await pipe.execute()
    except RedisError as exc:
        # Every limit protects a password, memory or money, so without one the answer is no
        logger.warning("rate limit %s cannot be checked: Redis is unavailable", name)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "The service is restarting. Please try again in a moment.",
            {"Retry-After": "10"},
        ) from exc
    if used > limit:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many requests. Please wait a moment and try again.",
            {"Retry-After": str(max(retry_after, 1))},
        )


def client_address(request: Request, header: str | None) -> str:
    """Whom a request counts against: an IPv4 address, or the /64 that one IPv6 customer holds."""
    named = request.headers.get(header) if header else None
    address = named or (request.client.host if request.client else "unknown")
    try:
        ip = ip_address(address)
    except ValueError:
        return address[:64]
    return str(ip_network((ip, 64), strict=False)) if isinstance(ip, IPv6Address) else str(ip)


def limit_by_ip(name: str, limit: int, window_s: int) -> Callable[[Request], Awaitable[None]]:
    async def guard(request: Request) -> None:
        state = request.app.state
        who = client_address(request, state.settings.client_ip_header)
        await check_limit(state.redis, name, who, limit, window_s)

    return guard
