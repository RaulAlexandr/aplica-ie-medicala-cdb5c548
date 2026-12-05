from statistics import median


def summarize(values: list[float], *, unit: str, minimum: int = 3, baseline: list[float] | None = None) -> dict:
    estimate = median(values) if len(values) >= minimum else None
    result = {"n": len(values), "estimate": estimate, "unit": unit,
              "state": "ready" if estimate is not None else "insufficient_data"}
    if baseline is not None:
        paired = list(zip(values, baseline, strict=False))
        errors = [(median([value for value, _ in paired[:index]]), actual, base)
                  for index, (actual, base) in enumerate(paired) if index >= minimum]
        result["evaluation"] = {
            "n": len(errors),
            "mae": sum(abs(prediction - actual) for prediction, actual, _ in errors) / len(errors) if errors else None,
            "baseline_mae": sum(abs(base - actual) for _, actual, base in errors) / len(errors) if errors else None,
        }
    return result
