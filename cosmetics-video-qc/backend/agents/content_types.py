"""P18: unclassified posts are stored with ``content_type`` NULL.

Every pool that asks for "other" must include those rows; otherwise a post that was saved
before its caption could be classified silently disappears from the prediction pools.
"""


def is_unclassified(value) -> bool:
    text = str(value or "").strip().lower()
    return text in ("", "other")


def content_type_predicate(content_type) -> str:
    """A PostgREST ``or_`` predicate where "other" also matches NULL."""
    value = str(content_type or "").strip().lower()
    if value == "other":
        return "content_type.eq.other,content_type.is.null"
    return f"content_type.eq.{value}"


def apply_content_type_filter(query, content_type):
    """Add the content_type predicate to a Supabase query, treating NULL as "other"."""
    value = str(content_type or "").strip().lower()
    if not value:
        return query
    if value == "other":
        return query.or_("content_type.eq.other,content_type.is.null")
    return query.eq("content_type", value)
