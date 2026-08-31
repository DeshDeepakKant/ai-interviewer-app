"""Plausible canned replies, so the whole app can be clicked through without an API key.

These read the prompt's own data blocks with simple rules. They are for demos and end-to-end
tests only; nothing here measures a candidate.
"""

import re
from collections.abc import Callable
from typing import Any

_BLOCK = re.compile(r"<untrusted_document ([^>]*)>\n(.*?)\n</untrusted_document>", re.DOTALL)
_ATTRIBUTE = re.compile(r'(\w+)="([^"]*)"')
_GITHUB_REPO = re.compile(r"https?://github\.com/[\w.-]+/[\w.-]+")
_URL = re.compile(r"https?://[^\s)>,]+")


def blocks(user: str, kind: str) -> list[tuple[dict[str, str], str]]:
    """(attributes, text) of every untrusted block of one type in a prompt."""
    found = [(dict(_ATTRIBUTE.findall(attrs)), text) for attrs, text in _BLOCK.findall(user)]
    return [(attrs, text) for attrs, text in found if attrs.get("type") == kind]


def resume_parse(user: str) -> dict[str, Any]:
    text = blocks(user, "resume")[0][1]
    urls = [url.rstrip(".") for url in dict.fromkeys(_URL.findall(text))]
    projects = []
    for url in dict.fromkeys(match.rstrip(".") for match in _GITHUB_REPO.findall(text)):
        name = url.rsplit("/", 1)[-1].removesuffix(".git")
        about = [line.strip(" -•*") for line in text.splitlines() if name.lower() in line.lower()]
        # A line that is little more than a name and a link says nothing to check
        claims = [line for line in about if len(_URL.sub("", line)) > 25]
        projects.append(
            {
                "name": name,
                "description": claims[0] if claims else "",
                "stack": [],
                "repo_urls": [url],
                "claims": [
                    {"text": c, "kind": "metric" if re.search(r"\d", c) else "feature"}
                    for c in claims[:4]
                ],
            }
        )
    links = [{"url": url, "kind": "github" if "github.com" in url else "other"} for url in urls]
    return {"projects": projects, "skills": [], "links": links, "injection_detected": False}


def repo_summarize(user: str) -> dict[str, Any]:
    parts = blocks(user, "code")
    symbols = re.findall(r"(?:def|class|function|const) (\w+)", " ".join(t for _, t in parts))
    names = ", ".join(dict.fromkeys(symbols[:4])) or "no named symbols"
    where = parts[0][0].get("path", "this repository") if parts else "this repository"
    about = f"It contains {names}."
    if not symbols:
        # The file and repository prompts hold earlier summaries, not code
        files = re.findall(r"^(\S+\.\w+): ", "\n".join(t for _, t in parts), re.MULTILINE)
        about = f"Its main code is in {', '.join(files[:3])}." if files else ""
    return {
        "summary": f"Demo summary of {where}. {about}".strip(),
        "key_responsibilities": list(dict.fromkeys(symbols[:3])),
        "notable_decisions": [],
        "complexity": "medium",
        "injection_detected": False,
    }


_TEMPLATES = {
    "code_understanding": "How does {name} work from start to end, and what depends on it?",
    "design_reasoning": "Why did you build {name} this way?",
    "tradeoffs_and_limitations": "What would stop working first in {name} at a hundred times the "
    "load?",
    "debugging_and_testing": "What happens in {name} when something it calls fails, and how would "
    "you notice?",
    "claim_substantiation": "What did you have to solve yourself to get {name} working?",
}


def question_gen(user: str) -> dict[str, Any]:
    level = re.findall(r"Difficulty: (L\d)", user)[0]
    focus = re.findall(r"Focus: (\w+)", user)[0]
    asked = user.partition("Questions already asked:")[2]
    excerpts = blocks(user, "code")
    # Prefer an excerpt that has not come up yet, then any other wording
    for attrs, text in excerpts:
        names = re.findall(r"(?:def|class|function|const) (\w+)", text)
        start, _, end = attrs["lines"].partition("-")
        name = names[0] if names else f"the code at line {start} of {attrs['path']}"
        question = _TEMPLATES[focus].format(name=name)
        if question not in asked:
            break
    else:
        question = f"Walk me through {name} line by line: question {asked.count('- ') + 1}."
    return {
        "question": question,
        "citations": [
            {
                "path": attrs["path"],
                "start_line": int(start),
                "end_line": min(int(end), int(start) + 11),
            }
        ],
        "difficulty": level,
        "intent": "Demo question",
        "expected_points": [f"Describes what {name} does", "Refers to specific details"],
    }


_UNCLEAR = re.compile(r"\b(?:repeat|rephrase|what do you mean|explain the question)\b", re.I)


def followup_decide(user: str) -> dict[str, Any]:
    """Longer answers count as better ones. Crude, but enough to see every branch."""
    answer = blocks(user, "answer")[0][1]
    length = len(answer.split())
    points = re.findall(r"^- (.+)$", user.partition("Expected points:")[2], re.MULTILINE)
    action = "followup" if length < 12 else "harder" if length > 40 else "next_topic"
    question = "Could you give a concrete example?" if action == "followup" else None
    reply = "Thank you, I have noted that."
    if length < 12 and _UNCLEAR.search(answer):
        action, question = "clarify", f"In other words: {blocks(user, 'question')[0][1]}"
    elif length < 12 and answer.rstrip().endswith("?"):
        action, question = "clarify", None
    return {
        "reply": reply,
        "depth": 1 if length < 12 else 3 if length > 40 else 2,
        "specificity": "vague" if length < 12 else "specific" if length > 40 else "partial",
        "claim_supported": "unclear",
        "covered_points": points[:1] if length >= 12 else [],
        "missing_points": points[1:] if length >= 12 else points,
        "next_action": action,
        "followup_question": question,
        "reason": "Demo mode judges only the length of the answer.",
    }


def doubt_reply(user: str) -> dict[str, Any]:
    if _UNCLEAR.search(blocks(user, "answer")[0][1]):
        return {"reply": "Of course, let me put it differently."}
    return {"reply": "Demo mode cannot answer that. Say what you remember about this code."}


_QUESTION_HEAD = re.compile(r"Question \(L\d, (?:asked for (\w+), )?about ([^\n]+?:\d+-\d+)")


def rubric_score(user: str) -> dict[str, Any]:
    """One score for each dimension that was asked about, from the longest answer to it."""
    longest: dict[str, tuple[str, str, str]] = {}  # dimension -> turn id, answer, code
    lengths = []
    focus, code_ref = "code_understanding", ""
    for attributes, text in _BLOCK.findall(user):
        attrs = dict(_ATTRIBUTE.findall(attributes))
        head = _QUESTION_HEAD.match(text)
        if attrs["type"] == "question" and head:
            focus, code_ref = head[1] or "code_understanding", head[2]
        elif attrs["type"] == "answer":
            lengths.append(len(text.split()))
            if focus not in longest or len(text) > len(longest[focus][1]):
                longest[focus] = (attrs["turn_id"], text, code_ref)
    average = sum(lengths) / len(lengths)
    best_turn = max(longest.values(), key=lambda found: len(found[1]))[0]
    return {
        "scores": [
            {
                "dimension": dimension,
                "score": 1 if len(text.split()) < 5 else 2 if len(text.split()) < 20 else 3,
                "confidence": 0.3,
                "quote": " ".join(text.split()[:20]),
                "turn_id": turn_id,
                "code_ref": code,
                "rationale": "Demo mode: based only on how long the answer was.",
            }
            for dimension, (turn_id, text, code) in longest.items()
        ],
        "not_assessed": [],  # the app gives a reason for each
        "strengths": [
            {"text": "Demo mode: this was the longest answer.", "turn_id": best_turn},
        ],
        "improvements": [
            {"text": "Demo mode: only longer answers score higher here.", "turn_id": None},
        ],
        "next_questions": ["Demo mode: which part of this code would you test first, and how?"],
        "recommendation": "insufficient_evidence" if average < 5 else "mixed",
        "headline": "Demo mode: a sample result that says nothing about the candidate.",
        "summary": "This report was written in demo mode, without a real AI model. "
        "It shows the format only and says nothing about the candidate.",
        "injection_detected": False,
    }


DEMO_REPLIES: dict[str, Callable[[str], Any]] = {
    "resume_parse": resume_parse,
    "repo_summarize": repo_summarize,
    "question_gen": question_gen,
    "followup_decide": followup_decide,
    "doubt_reply": doubt_reply,
    "rubric_score": rubric_score,
}
