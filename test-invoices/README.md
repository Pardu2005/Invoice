# Synthetic test invoices (starter set of 4)

All data is fictional. Upload in numeric order into a fresh database (08 depends on 01).

| # | File | Expected verdict | Expected issues | Why |
| --- | --- | --- | --- | --- |
| 01 | `01_clean_gst_intrastate.pdf` | SAFE_TO_APPROVE | - | Clean digital PDF, CGST+SGST, mixed 12% and 18% lines. Upload FIRST (later duplicates refer to it). |
| 04 | `04_scan_noisy.jpg` | NEEDS_REVIEW | low_confidence_possible | Scan-style JPG: slight rotation, blur, noise, dust. Values are correct on the page; verdict depends on model confidence. SAFE is also acceptable if every field is read correctly. |
| 06 | `06_math_error_total.pdf` | NEEDS_REVIEW | total_math | Printed grand total (76,756.00) is 1,000.00 higher than taxable + tax (75,756.00). Line math is correct; only the grand total is wrong. |
| 08 | `08_exact_duplicate_of_01.pdf` | BLOCKED | duplicate_file | Byte-identical copy of 01. Same sha256 hash. |

Ground truth per file is in `expected/` (amounts in minor units; `totalAmountMinor` is the grand total as printed).
More cases (discount trap, 3-document bundle, ambiguous date, prompt injection, multipage, GBP) come from `scripts/generate_invoices.py`.
