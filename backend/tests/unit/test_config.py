"""DATABASE_URL has to work in whatever form a database host hands it out."""

import inspect

import asyncpg
import pytest
from psycopg.conninfo import conninfo_to_dict
from pydantic import ValidationError
from sqlalchemy import make_url
from sqlalchemy.ext.asyncio import create_async_engine

from app.services.interview.checkpoints import libpq_url
from tests.conftest import SettingsFactory

ASYNCPG = "postgresql+asyncpg://u:p@h/db"
# As given, for asyncpg, and the sslmode that psycopg should end up with
HOSTED_URLS = [
    ("postgres://u:p@h/db", ASYNCPG, None),
    ("postgresql://u:p@h/db", ASYNCPG, None),  # Render
    (ASYNCPG, ASYNCPG, None),
    ("postgresql://u:p@h/db?sslmode=require", f"{ASYNCPG}?ssl=require", "require"),
    (  # Neon
        "postgresql://u:p@h/db?sslmode=require&channel_binding=require",
        f"{ASYNCPG}?ssl=require",
        "require",
    ),
    ("postgresql://u:p@h/db?ssl=true", f"{ASYNCPG}?ssl=require", "require"),
    (f"{ASYNCPG}?ssl=require", f"{ASYNCPG}?ssl=require", "require"),
    ("postgres://u:p@h/db?sslmode=verify-full", f"{ASYNCPG}?ssl=verify-full", "verify-full"),
]


@pytest.mark.parametrize(("given", "expected", "sslmode"), HOSTED_URLS)
def test_hosted_database_urls_work_with_both_drivers(
    make_settings: SettingsFactory, given: str, expected: str, sslmode: str | None
) -> None:
    url = make_settings(database_url=given).database_url
    assert url == expected

    _, arguments = create_async_engine(url).dialect.create_connect_args(make_url(url))
    inspect.signature(asyncpg.connect).bind(**arguments)  # TypeError if it takes no such argument

    parameters = conninfo_to_dict(libpq_url(url))  # libpq refuses parameters it does not know
    assert parameters.get("sslmode") == sslmode
    assert (parameters["host"], parameters["user"], parameters["dbname"]) == ("h", "u", "db")


def test_passwords_with_special_characters_survive(make_settings: SettingsFactory) -> None:
    url = make_settings(database_url="postgres://u:p%40ss%2Fw%3Ard%251@h/db").database_url
    assert make_url(url).password == "p@ss/w:rd%1"
    assert conninfo_to_dict(libpq_url(url))["password"] == "p@ss/w:rd%1"


def test_errors_name_the_setting_but_not_its_value(make_settings: SettingsFactory) -> None:
    """They end up in the host's logs."""
    with pytest.raises(ValidationError) as error:
        make_settings(jwt_secret="hunter2")
    assert "jwt_secret" in str(error.value)
    assert "hunter2" not in str(error.value)
