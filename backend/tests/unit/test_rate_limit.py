from starlette.requests import Request

from app.core.rate_limit import client_address


def request(client: str | None, **headers: str) -> Request:
    return Request(
        {
            "type": "http",
            "client": (client, 1234) if client else None,
            "headers": [
                (name.replace("_", "-").encode(), v.encode()) for name, v in headers.items()
            ],
        }
    )


def test_the_connection_counts_unless_a_header_is_configured() -> None:
    asked = request("10.0.0.1", cf_connecting_ip="203.0.113.7", x_forwarded_for="1.2.3.4")
    assert client_address(asked, None) == "10.0.0.1"
    assert client_address(asked, "CF-Connecting-IP") == "203.0.113.7"


def test_a_missing_header_falls_back_to_the_connection() -> None:
    assert client_address(request("10.0.0.1"), "CF-Connecting-IP") == "10.0.0.1"
    assert client_address(request(None), "CF-Connecting-IP") == "unknown"


def test_all_addresses_of_one_ipv6_customer_count_together() -> None:
    first = client_address(request("2001:db8:1:2::1"), None)
    second = client_address(request("2001:db8:1:2:ffff:ffff:ffff:ffff"), None)
    neighbour = client_address(request("2001:db8:1:3::1"), None)
    assert first == second != neighbour


def test_a_value_that_is_no_address_cannot_make_a_long_key() -> None:
    assert len(client_address(request("x" * 5000), None)) == 64
