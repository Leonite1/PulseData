import json
import os
from typing import Dict, List, Optional, Tuple

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.linear_model import Ridge
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.preprocessing import StandardScaler

DATA_PATH = "sales_data.csv"
MODELS_DIR = "models"

BEST_MODEL_PATH = os.path.join(MODELS_DIR, "best_model.pkl")
SCALER_PATH = os.path.join(MODELS_DIR, "scaler.pkl")
FEATURES_PATH = os.path.join(MODELS_DIR, "feature_columns.pkl")
METRICS_PATH = os.path.join(MODELS_DIR, "metrics.json")

MODEL_CANDIDATES = {
    "Ridge Linear Regression": {
        "model": lambda: Ridge(alpha=50.0),
        "scale": True,
    },
    "Gradient Boosting Regressor": {
        "model": lambda: GradientBoostingRegressor(
            n_estimators=180,
            learning_rate=0.05,
            max_depth=3,
            min_samples_leaf=3,
            random_state=42,
        ),
        "scale": False,
    },
}


def ensure_models_dir() -> None:
    os.makedirs(MODELS_DIR, exist_ok=True)


def load_dataset(path: str = DATA_PATH) -> pd.DataFrame:
    df = pd.read_csv(path)

    required_columns = {
        "date",
        "country",
        "industry",
        "product",
        "search_interest",
        "social_mentions",
        "website_visits",
        "ad_spend",
        "sales",
    }

    missing = required_columns.difference(df.columns)
    if missing:
        raise ValueError(f"Missing required columns: {sorted(list(missing))}")

    df["date"] = pd.to_datetime(df["date"])
    return df.sort_values("date").reset_index(drop=True)


def create_features(df: pd.DataFrame) -> pd.DataFrame:
    group_columns = ["country", "industry", "product"]
    data = df.sort_values(group_columns + ["date"]).reset_index(drop=True).copy()
    grouped = data.groupby(group_columns, group_keys=False)

    data["day_index"] = grouped.cumcount() + 1
    data["weekday"] = data["date"].dt.weekday
    data["month"] = data["date"].dt.month
    data["week_of_year"] = data["date"].dt.isocalendar().week.astype(int)
    data["weekday_sin"] = np.sin(2 * np.pi * data["weekday"] / 7)
    data["weekday_cos"] = np.cos(2 * np.pi * data["weekday"] / 7)
    data["day_sin_14"] = np.sin(2 * np.pi * data["day_index"] / 14)
    data["day_cos_14"] = np.cos(2 * np.pi * data["day_index"] / 14)
    data["day_sin_30"] = np.sin(2 * np.pi * data["day_index"] / 30)
    data["day_cos_30"] = np.cos(2 * np.pi * data["day_index"] / 30)

    data["sales_lag_1"] = grouped["sales"].shift(1)
    data["sales_lag_2"] = grouped["sales"].shift(2)
    data["sales_lag_3"] = grouped["sales"].shift(3)

    data["sales_rolling_mean_3"] = grouped["sales"].transform(
        lambda values: values.rolling(window=3).mean().shift(1)
    )
    data["sales_rolling_mean_7"] = grouped["sales"].transform(
        lambda values: values.rolling(window=7).mean().shift(1)
    )
    data["sales_rolling_std_3"] = grouped["sales"].transform(
        lambda values: values.rolling(window=3).std().shift(1)
    )

    data["sales_growth_1"] = grouped["sales"].pct_change(periods=1).groupby(
        [data[col] for col in group_columns]
    ).shift(1)
    data["sales_growth_3"] = grouped["sales"].pct_change(periods=3).groupby(
        [data[col] for col in group_columns]
    ).shift(1)

    data["search_lag_1"] = grouped["search_interest"].shift(1)
    data["social_lag_1"] = grouped["social_mentions"].shift(1)
    data["visits_lag_1"] = grouped["website_visits"].shift(1)
    data["ad_spend_lag_1"] = grouped["ad_spend"].shift(1)
    data["ad_spend_lag_2"] = grouped["ad_spend"].shift(2)
    data["ad_spend_lag_3"] = grouped["ad_spend"].shift(3)
    data["ad_spend_rolling_mean_3"] = grouped["ad_spend"].transform(
        lambda values: values.rolling(window=3).mean().shift(1)
    )
    data["ad_spend_rolling_mean_7"] = grouped["ad_spend"].transform(
        lambda values: values.rolling(window=7).mean().shift(1)
    )

    data["search_growth_1"] = grouped["search_interest"].pct_change(periods=1).groupby(
        [data[col] for col in group_columns]
    ).shift(1)
    data["social_growth_1"] = grouped["social_mentions"].pct_change(periods=1).groupby(
        [data[col] for col in group_columns]
    ).shift(1)
    data["visits_growth_1"] = grouped["website_visits"].pct_change(periods=1).groupby(
        [data[col] for col in group_columns]
    ).shift(1)
    data["ad_spend_growth_1"] = grouped["ad_spend"].pct_change(periods=1).groupby(
        [data[col] for col in group_columns]
    ).shift(1)

    data["engagement_ratio"] = (
        data["social_mentions"] / data["website_visits"]
    ).groupby([data[col] for col in group_columns]).shift(1)
    data["search_to_visit_ratio"] = (
        data["search_interest"] / data["website_visits"]
    ).groupby([data[col] for col in group_columns]).shift(1)
    data["ad_efficiency_proxy"] = (
        data["website_visits"] / data["ad_spend"]
    ).groupby([data[col] for col in group_columns]).shift(1)
    data["sales_per_ad_dollar"] = (
        data["sales"] / data["ad_spend"]
    ).groupby([data[col] for col in group_columns]).shift(1)
    data["ad_spend_per_sale"] = (
        data["ad_spend"] / data["sales"]
    ).groupby([data[col] for col in group_columns]).shift(1)
    data["ad_to_search_ratio"] = (
        data["ad_spend"] / data["search_interest"]
    ).groupby([data[col] for col in group_columns]).shift(1)
    data["ad_to_visit_ratio"] = (
        data["ad_spend"] / data["website_visits"]
    ).groupby([data[col] for col in group_columns]).shift(1)

    data = data.replace([np.inf, -np.inf], np.nan)
    data = data.dropna().sort_values("date").reset_index(drop=True)

    return data


def encode_categorical_columns(df: pd.DataFrame) -> pd.DataFrame:
    return pd.get_dummies(
        df,
        columns=["country", "industry", "product"],
        drop_first=False,
        dtype=int,
    )


def time_based_split(
    df: pd.DataFrame,
    train_ratio: float = 0.8
) -> Tuple[pd.DataFrame, pd.DataFrame]:
    split_index = int(len(df) * train_ratio)
    train_df = df.iloc[:split_index].copy()
    test_df = df.iloc[split_index:].copy()
    return train_df, test_df


def calculate_metrics(y_true: pd.Series, y_pred: np.ndarray) -> Dict[str, float]:
    mae = mean_absolute_error(y_true, y_pred)
    mse = mean_squared_error(y_true, y_pred)
    rmse = float(np.sqrt(mse))
    r2 = r2_score(y_true, y_pred)
    mape = float(np.mean(np.abs((y_true - y_pred) / y_true)) * 100)

    return {
        "mae": round(float(mae), 4),
        "mse": round(float(mse), 4),
        "rmse": round(float(rmse), 4),
        "r2": round(float(r2), 4),
        "mape": round(float(mape), 4),
    }


def fit_candidate(
    model_name: str,
    X_train: pd.DataFrame,
    y_train: pd.Series,
    X_test: pd.DataFrame,
) -> Tuple[object, Optional[StandardScaler], np.ndarray, np.ndarray]:
    candidate = MODEL_CANDIDATES[model_name]
    scaler = StandardScaler() if candidate["scale"] else None

    if scaler is not None:
        X_train_model = scaler.fit_transform(X_train)
        X_test_model = scaler.transform(X_test)
    else:
        X_train_model = X_train
        X_test_model = X_test

    model = candidate["model"]()
    model.fit(X_train_model, y_train)

    train_predictions = model.predict(X_train_model)
    test_predictions = model.predict(X_test_model)

    return model, scaler, train_predictions, test_predictions


def fit_final_candidate(
    model_name: str,
    X_all: pd.DataFrame,
    y_all: pd.Series,
) -> Tuple[object, Optional[StandardScaler]]:
    candidate = MODEL_CANDIDATES[model_name]
    scaler = StandardScaler() if candidate["scale"] else None
    X_model = scaler.fit_transform(X_all) if scaler is not None else X_all
    model = candidate["model"]()
    model.fit(X_model, y_all)
    return model, scaler


def train() -> Dict[str, object]:
    ensure_models_dir()

    raw_df = load_dataset()
    feature_df = create_features(raw_df)
    encoded_df = encode_categorical_columns(feature_df)

    if encoded_df.empty:
        raise ValueError("Dataset became empty after feature engineering.")

    target_column = "sales"

    feature_columns = [
        col for col in encoded_df.columns
        if col not in {"date", "sales"}
    ]

    train_df, test_df = time_based_split(encoded_df, train_ratio=0.8)

    X_train = train_df[feature_columns]
    y_train = train_df[target_column]

    X_test = test_df[feature_columns]
    y_test = test_df[target_column]

    X_all = encoded_df[feature_columns]
    y_all = encoded_df[target_column]

    candidate_results = {}
    best_name = None
    best_mape = None

    for model_name in MODEL_CANDIDATES:
        _, _, _, test_predictions = fit_candidate(
            model_name,
            X_train,
            y_train,
            X_test,
        )
        metrics = calculate_metrics(y_test, test_predictions)
        candidate_results[model_name] = metrics

        if best_mape is None or metrics["mape"] < best_mape:
            best_name = model_name
            best_mape = metrics["mape"]

    metrics = candidate_results[best_name]
    final_model, final_scaler = fit_final_candidate(best_name, X_all, y_all)

    summary = {
        "model": best_name,
        **metrics,
        "candidate_models": candidate_results,
        "train_rows": int(len(train_df)),
        "test_rows": int(len(test_df)),
        "feature_count": int(len(feature_columns)),
        "dataset_rows_after_engineering": int(len(encoded_df)),
    }

    joblib.dump(final_model, BEST_MODEL_PATH)
    joblib.dump(final_scaler, SCALER_PATH)
    joblib.dump(feature_columns, FEATURES_PATH)

    with open(METRICS_PATH, "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2)

    return {"summary": summary}


if __name__ == "__main__":
    result = train()
    print("Training completed.")
    print(json.dumps(result["summary"], indent=2))
