"""RUN 5l / Step 3: the classifier accepts a one-element array.

The 16:40 run's first classification attempt returned a JSON array holding ONE
object and was rejected as an unusable shape, forcing a retry. The object carried
every key the prompt asks for, so the retry was pure waste.

The tolerance is deliberately narrow: a longer list means the model returned several
classifications and there is no safe way to pick one, so it stays rejected along with
an empty list.
"""

from __future__ import annotations

from agents import classifier


def _object() -> dict:
    return {"content_type": "product", "product_category": "skincare", "confidence": 0.9}


# --------------------------------------------------------------------------- #
# the shape predicate
# --------------------------------------------------------------------------- #
def test_a_plain_object_is_usable():
    assert classifier._has_usable_shape(_object()) is True


def test_a_one_element_array_is_usable():
    assert classifier._has_usable_shape([_object()]) is True


def test_a_two_element_array_is_not_usable():
    assert classifier._has_usable_shape([_object(), _object()]) is False


def test_an_empty_array_is_not_usable():
    assert classifier._has_usable_shape([]) is False


def test_an_array_of_non_objects_is_not_usable():
    assert classifier._has_usable_shape(["product"]) is False
    assert classifier._has_usable_shape([["nested"]]) is False


def test_an_object_without_expected_keys_is_not_usable():
    assert classifier._has_usable_shape({"unrelated": 1}) is False


def test_non_container_values_are_not_usable():
    for value in (None, 42, "product", 3.5, True):
        assert classifier._has_usable_shape(value) is False


# --------------------------------------------------------------------------- #
# the unwrap helper
# --------------------------------------------------------------------------- #
def test_unwrap_returns_the_single_object():
    obj = _object()
    assert classifier._unwrap_single_object([obj]) is obj


def test_unwrap_leaves_other_shapes_alone():
    assert classifier._unwrap_single_object([]) == []
    assert classifier._unwrap_single_object([_object(), _object()]) != _object()
    assert classifier._unwrap_single_object({"a": 1}) == {"a": 1}
    assert classifier._unwrap_single_object(None) is None


# --------------------------------------------------------------------------- #
# end to end: no retry is spent on a one-element array
# --------------------------------------------------------------------------- #
def test_a_one_element_array_is_accepted_without_a_retry(monkeypatch):
    calls = {"n": 0}

    def fake_call(*_args, **_kwargs):
        calls["n"] += 1
        return [_object()]

    monkeypatch.setattr(classifier, "_call_classifier", fake_call)

    result = classifier.classify([], "transcript")

    assert calls["n"] == 1, "a one-element array must not trigger the retry"
    assert result["content_type"] == "product"
    assert result["needs_manual_review"] is False
    assert not result.get("degraded")


def test_a_longer_array_still_triggers_the_retry_and_then_fails_closed(monkeypatch):
    calls = {"n": 0}

    def fake_call(*_args, **_kwargs):
        calls["n"] += 1
        return [_object(), _object()]

    monkeypatch.setattr(classifier, "_call_classifier", fake_call)

    result = classifier.classify([], "transcript")

    assert calls["n"] == 2, "a longer array must still retry once"
    assert result["degraded"] is True
    assert result["needs_manual_review"] is True
    assert result["content_type"] == "product"


def test_a_one_element_array_on_the_retry_also_succeeds(monkeypatch):
    calls = {"n": 0}

    def fake_call(*_args, **_kwargs):
        calls["n"] += 1
        return [] if calls["n"] == 1 else [_object()]

    monkeypatch.setattr(classifier, "_call_classifier", fake_call)

    result = classifier.classify([], "transcript")

    assert calls["n"] == 2
    assert result["degraded"] is False
    assert result["content_type"] == "product"
