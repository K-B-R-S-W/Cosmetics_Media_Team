

def test_a_sinhala_keyword_matches_inside_an_inflected_word_but_english_stays_whole_word():
    from trends.relevance import score_relevance

    cats = [{"slug": "skincare", "include_keywords": ["මුහුණ", "spf"], "sort_order": 1}]
    sinhala = score_relevance({"caption": "ඔයාගේ මුහුණට ගැලපෙන cream එක"}, cats)
    assert sinhala["score"] == 0.5 and sinhala["hits"] == ["මුහුණ"]
    # English keeps whole-word matching: 'spf' is not found inside another word
    assert score_relevance({"caption": "wispful"}, cats)["score"] == 0.0
    assert score_relevance({"caption": "use #spf daily"}, cats)["score"] == 0.5


def test_a_one_word_keyword_counts_inside_a_hashtag_but_not_inside_plain_words():
    from trends.relevance import score_relevance

    cats = [{"slug": "skincare", "include_keywords": ["skincare", "skin care"], "sort_order": 1}]
    assert score_relevance({"caption": "NOPE #professionalskincare"}, cats)["score"] == 0.5
    assert score_relevance({"caption": "#skincareroutine tonight"}, cats)["score"] == 0.5
    assert score_relevance({"caption": "my skincarebag is full"}, cats)["score"] == 0.0
    assert score_relevance({"caption": "#nothing here"}, cats)["score"] == 0.0
