def eligible(age_days: int, unused: bool) -> bool:
    # Count calendar days.
    return unused and age_days <= 30
