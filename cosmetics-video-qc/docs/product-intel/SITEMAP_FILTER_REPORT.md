# Product Intel — sitemap product-URL filter report

Source: Colab run v4 (25 Nov 2026). Counts are test-time evidence and are
recomputed by the first real run. Raw v4 CSVs/JSONL stay untracked.

Only real product-detail paths are kept. Blog, category, brand-listing,
product-list, search, cart, root, asset and duplicate URLs are removed.

| Store | Sitemap URLs | Raw product URLs | Unique kept | Removed | Removed by reason |
| --- | ---: | ---: | ---: | ---: | --- |
| beautyharbour.lk | 1307 | 771 | 386 | 921 | duplicate_product_url 385, non_product_path:blog 6, non_product_path:cart 2, non_product_path:privacy-policy 2, non_product_path:root 2, non_product_path:search 21, non_product_path:shop 495, non_product_path:terms-condition 2, other_non_product 6 |
| hibeauty.lk | 47 | 34 | 34 | 13 | non_product_path:categories 10, non_product_path:collections 2, non_product_path:root 1 |
| watsans.lk | 3066 | 2787 | 2786 | 280 | duplicate_product_url 1, non_product_path:blog-details 9, non_product_path:brand 168, non_product_path:product-list 102 |

## Validation

- **beautyharbour.lk**: filter kept 386 of 771 v4 product-prefixed URLs; v4 reported 771 product URLs.
  Raw product-prefixed URLs: 771; unique kept: 386; duplicate product URLs removed: 385; non-product URLs removed: 536.
  Removed buckets: {'duplicate_product_url': 385, 'non_product_path:blog': 6, 'non_product_path:cart': 2, 'non_product_path:privacy-policy': 2, 'non_product_path:root': 2, 'non_product_path:search': 21, 'non_product_path:shop': 495, 'non_product_path:terms-condition': 2, 'other_non_product': 6}.
- **hibeauty.lk**: filter kept 34 of 34 v4 product-prefixed URLs; v4 reported 34 product URLs.
  Raw product-prefixed URLs: 34; unique kept: 34; duplicate product URLs removed: 0; non-product URLs removed: 13.
  Removed buckets: {'non_product_path:categories': 10, 'non_product_path:collections': 2, 'non_product_path:root': 1}.
- **watsans.lk**: filter kept 2786 of 2786 v4 product-prefixed URLs; v4 reported 2786 product URLs.
  Raw product-prefixed URLs: 2787; unique kept: 2786; duplicate product URLs removed: 1; non-product URLs removed: 279.
  Removed buckets: {'duplicate_product_url': 1, 'non_product_path:blog-details': 9, 'non_product_path:brand': 168, 'non_product_path:product-list': 102}.

## Notes

- beautyharbour.lk: the v4 sitemap had 1,307 URLs and 771 product-prefixed URLs.
  After canonicalising www/non-www, 386 unique product-detail URLs remain; 385 are
  duplicate host variants and 536 are shop/category/search/blog/root/legal/cart pages.
- hibeauty.lk: 47 sitemap URLs, 34 product-detail URLs; categories, collections
  and the root are removed.
- watsans.lk: 3,066 sitemap URLs, 2,787 product-prefixed URLs; 2,786 unique
  product-detail URLs remain; brand, product-list and blog-details pages are removed,
  plus one duplicate/invalid product-detail URL.
- The live run recomputes these counters and records them in each store scan.
