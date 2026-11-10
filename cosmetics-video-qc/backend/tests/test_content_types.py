"""P18: NULL content_type must count as "other" in every backend pool."""

from agents.content_types import (
    apply_content_type_filter,
    content_type_predicate,
    is_unclassified,
)


class FakeQuery:
    def __init__(self):
        self.calls = []

    def eq(self, column, value):
        self.calls.append(("eq", column, value))
        return self

    def or_(self, expression):
        self.calls.append(("or_", expression))
        return self


def test_other_matches_null_and_other():
    query = apply_content_type_filter(FakeQuery(), "other")
    assert query.calls == [("or_", "content_type.eq.other,content_type.is.null")]


def test_a_specific_type_uses_eq():
    query = apply_content_type_filter(FakeQuery(), "product")
    assert query.calls == [("eq", "content_type", "product")]


def test_an_empty_type_adds_no_filter():
    query = apply_content_type_filter(FakeQuery(), "")
    assert query.calls == []


def test_predicate_is_other_null_or_eq():
    assert content_type_predicate("other") == "content_type.eq.other,content_type.is.null"
    assert content_type_predicate("skincare") == "content_type.eq.skincare"


def test_is_unclassified_accepts_null_and_other():
    assert is_unclassified(None)
    assert is_unclassified("")
    assert is_unclassified("other")
    assert not is_unclassified("product")
