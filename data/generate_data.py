"""Generate synthetic FY2025 budget and actuals for Kestrel Outdoor Co. (fictional).

Run: python data/generate_data.py
Output is deterministic (fixed seed), so re-running gives identical files.
"""
import csv, random
from pathlib import Path

SEED = 2025
OUT = Path(__file__).parent
MONTHS = [f"2025-{m:02d}" for m in range(1, 13)]

# (department, gl_code, account, category, annual budget £)
LINES = [
    ("Sales", 4000, "Store revenue", "Revenue", 14_400_000),
    ("Sales", 4100, "Online revenue", "Revenue", 9_600_000),
    ("Sales", 4200, "Wholesale revenue", "Revenue", 3_000_000),
    ("Sales", 5000, "Cost of goods sold", "COGS", 12_960_000),
    ("Sales", 5100, "Payment processing fees", "COGS", 405_000),
    ("Sales", 6000, "Salaries", "Opex", 2_160_000),
    ("Sales", 6010, "Sales commissions", "Opex", 540_000),
    ("Operations", 5200, "Inbound freight", "COGS", 780_000),
    ("Operations", 5300, "Outbound delivery", "COGS", 960_000),
    ("Operations", 6000, "Salaries", "Opex", 1_440_000),
    ("Operations", 6100, "Warehouse rent", "Opex", 720_000),
    ("Operations", 6110, "Utilities", "Opex", 216_000),
    ("Operations", 6120, "Packaging", "Opex", 288_000),
    ("Marketing", 6000, "Salaries", "Opex", 720_000),
    ("Marketing", 6200, "Paid search", "Opex", 600_000),
    ("Marketing", 6210, "Paid social", "Opex", 480_000),
    ("Marketing", 6220, "Influencer partnerships", "Opex", 180_000),
    ("Marketing", 6230, "Events and sponsorships", "Opex", 120_000),
    ("Technology", 6000, "Salaries", "Opex", 960_000),
    ("Technology", 6300, "Software subscriptions", "Opex", 216_000),
    ("Technology", 6310, "Cloud hosting", "Opex", 168_000),
    ("Technology", 6320, "Contractors", "Opex", 240_000),
    ("Finance & Admin", 6000, "Salaries", "Opex", 600_000),
    ("Finance & Admin", 6400, "Audit and legal", "Opex", 132_000),
    ("Finance & Admin", 6410, "Insurance", "Opex", 96_000),
    ("Finance & Admin", 6420, "Office rent", "Opex", 240_000),
    ("Finance & Admin", 6430, "Bank charges", "Opex", 36_000),
]

# Seasonality for sales-driven lines (outdoor retail: spring/summer peak, Black Friday + Christmas)
SEASON = [0.70, 0.70, 0.85, 1.00, 1.10, 1.20, 1.25, 1.15, 0.95, 0.85, 1.05, 1.20]
SEASONAL_ACCOUNTS = {4000, 4100, 4200, 5000, 5100, 6010, 5200, 5300, 6120}

# Planted variance stories: (month(s), department, gl_code, multiplier)
STORIES = [
    # 1. Courier price rise from February: outbound delivery runs ~18% over plan for the rest of the year
    ([m for m in MONTHS if m >= "2025-02"], "Operations", 5300, 1.18),
    # 2. Summer paid-social campaign launched early and scaled up
    (["2025-06", "2025-07", "2025-08"], "Marketing", 6210, 1.45),
    # 3. Black Friday and Christmas online sales beat plan
    (["2025-11", "2025-12"], "Sales", 4100, 1.12),
    # 4. July store revenue shortfall (no department note -> tests the AI guardrail)
    (["2025-07"], "Sales", 4000, 0.91),
    # 5. September cloud hosting overrun during a platform migration
    (["2025-09"], "Technology", 6310, 1.60),
    # 6. Year-end audit fees billed in March above plan
    (["2025-03"], "Finance & Admin", 6400, 1.75),
]

NOTES = [
    ("2025-02", "Operations", "Courier contract renewed in February at higher per-parcel rates; delivery costs up across the board."),
    ("2025-03", "Finance & Admin", "Year-end audit needed extra fieldwork days on inventory counts, billed in March."),
    ("2025-06", "Marketing", "Summer paid social campaign brought forward from July and budget increased to hit launch targets."),
    ("2025-07", "Marketing", "Paid social campaign continued at the higher level through July."),
    ("2025-08", "Marketing", "Final month of the extended summer campaign; spend returns to plan from September."),
    ("2025-09", "Technology", "Cloud costs ran double during the migration to the new e-commerce platform; old and new systems ran in parallel."),
    ("2025-11", "Sales", "Black Friday online promotion outperformed; strong demand for winter jackets."),
    ("2025-12", "Sales", "Christmas online orders remained strong after Black Friday."),
]

CONFIG = [
    ("pct_threshold", 0.05, "Flag if |variance %| is at least this (5%)"),
    ("abs_threshold", 10000, "Always flag if |variance £| is at least this"),
    ("floor", 2000, "Minimum £ variance for the % rule to apply"),
    ("company", "Kestrel Outdoor Co.", "Company name used in the report"),
    ("currency", "GBP", "Reporting currency"),
]


def build():
    rng = random.Random(SEED)
    budget, actuals = [], []
    for m_i, month in enumerate(MONTHS):
        for dept, gl, acct, cat, annual in LINES:
            base = annual / 12
            if gl in SEASONAL_ACCOUNTS:
                base *= SEASON[m_i] / (sum(SEASON) / 12)
            b = round(base / 100) * 100
            noise = rng.gauss(0, 0.012)
            mult = 1.0
            for months, sd, sg, k in STORIES:
                if month in months and sd == dept and sg == gl:
                    mult *= k
            # COGS follows revenue a little: keep it simple and independent apart from noise
            a = round(b * mult * (1 + noise))
            budget.append((month, dept, gl, acct, cat, b))
            actuals.append((month, dept, gl, acct, cat, a))
    return budget, actuals


def main():
    budget, actuals = build()
    header = ("month", "department", "gl_code", "account", "category", "amount")
    for name, rows in (("budget", budget), ("actuals", actuals)):
        with open(OUT / f"{name}.csv", "w", newline="") as f:
            w = csv.writer(f, lineterminator="\n"); w.writerow(header); w.writerows(rows)
    with open(OUT / "notes.csv", "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n"); w.writerow(("month", "department", "note")); w.writerows(NOTES)
    with open(OUT / "config.csv", "w", newline="") as f:
        w = csv.writer(f, lineterminator="\n"); w.writerow(("key", "value", "description")); w.writerows(CONFIG)
    print(f"budget rows={len(budget)} actual rows={len(actuals)} lines={len(LINES)}")


if __name__ == "__main__":
    main()
