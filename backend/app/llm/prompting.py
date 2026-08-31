import re
from dataclasses import dataclass
from functools import lru_cache
from html import escape
from pathlib import Path

PROMPTS_DIR = Path(__file__).parent / "prompts"
# Also with other characters in between, such as invisible ones, and with look-alikes of "<": a
# model may read those as the real tag
_DELIMITER = re.compile(
    r"[<\uff1c\ufe64](?=\W{0,20}" + r"[\W_]{0,3}".join("untrusteddocument") + ")", re.IGNORECASE
)


@dataclass(frozen=True)
class Prompt:
    id: str
    version: int
    system: str


@lru_cache
def load_prompt(prompt_id: str) -> Prompt:
    """Read prompts/<id>.md: a `version: N` line, `---`, then the instructions."""
    header, _, body = (PROMPTS_DIR / f"{prompt_id}.md").read_text().partition("\n---\n")
    match = re.fullmatch(r"version: (\d+)", header.strip())
    if match is None or not body.strip():
        raise ValueError(f"prompt {prompt_id} needs a 'version: N' header followed by '---'")
    preamble = (PROMPTS_DIR / "_preamble.md").read_text().strip()
    return Prompt(prompt_id, int(match[1]), f"{preamble}\n\n{body.strip()}")


def untrusted(kind: str, text: str, **attributes: object) -> str:
    """Wrap candidate-controlled text so that it cannot close its own delimiter."""
    extra = "".join(f' {name}="{escape(str(value))}"' for name, value in attributes.items())
    safe = _DELIMITER.sub("&lt;", text)
    return f'<untrusted_document type="{escape(kind)}"{extra}>\n{safe}\n</untrusted_document>'
