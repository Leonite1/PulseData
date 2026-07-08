from __future__ import annotations

import os
import re
import sqlite3
from datetime import datetime
from typing import Optional

import joblib
import numpy as np
import pandas as pd
from flask import Flask, Response, jsonify, redirect, render_template, request, session
from sklearn.ensemble import ExtraTreesRegressor, GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression, Ridge
from sklearn.preprocessing import StandardScaler
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.secret_key = os.environ.get("MICROTREND_SECRET_KEY", "local-microtrend-secret-key")
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
app.config["TEMPLATES_AUTO_RELOAD"] = True


@app.before_request
def prefer_localhost_url():
    if request.host.startswith("127.0.0.1:"):
        query_string = request.query_string.decode("utf-8")
        target = f"http://localhost:5000{request.path}"
        if query_string:
            target = f"{target}?{query_string}"
        return redirect(target, code=302)


@app.after_request
def add_no_cache_headers(response):
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    response.headers["Pragma"] = "no-cache"
    response.headers["Expires"] = "0"
    return response

DATA_PATH = "sales_data.csv"
MODELS_DIR = "models"
DATABASE_PATH = "app.db"
ADMIN_EMAIL = "admin@demo.com"
ADMIN_PASSWORD = "admin123"
ADMIN_DISPLAY_NAME = "Leonite"

BEST_MODEL_PATH = os.path.join(MODELS_DIR, "best_model.pkl")
SCALER_PATH = os.path.join(MODELS_DIR, "scaler.pkl")
FEATURES_PATH = os.path.join(MODELS_DIR, "feature_columns.pkl")

ESTIMATED_PROFIT_PER_SALE = 2.0
ESTIMATED_PRODUCT_COST_PER_UNIT = 5.0
AD_SPEND_UPLIFT_SCENARIO = 1.2
OPTIMIZATION_SCENARIO_LIFTS = [-30, -20, -10, 0, 10, 20, 30, 40, 50]
OPTIMIZATION_FORECAST_HORIZONS = [7, 30, 60]
RIDGE_ALPHA_OPTIONS = [0.1, 1, 5, 10, 25, 50]
DISPLAY_RIDGE_ALPHA = 1.0
GRADIENT_BOOSTING_CONFIG = {
    "n_estimators": 180,
    "learning_rate": 0.05,
    "max_depth": 3,
    "min_samples_leaf": 3,
    "random_state": 42,
}
RANDOM_FOREST_CONFIG = {
    "n_estimators": 260,
    "max_depth": 8,
    "min_samples_leaf": 2,
    "random_state": 42,
}
EXTRA_TREES_CONFIG = {
    "n_estimators": 320,
    "max_depth": 8,
    "min_samples_leaf": 2,
    "random_state": 42,
}
IMPORTANT_ACTIVITY_ACTIONS = (
    "Logged in",
    "Logged out",
    "Signed up",
    "Changed name",
    "Changed password",
    "Deleted account",
)

MODEL_CACHE = None
DATASET_CACHE = None
CHART_CACHE = {}

TIME_WINDOWS = {
    "last_30_days": 30,
    "last_60_days": 60,
    "last_90_days": 90,
    "last_180_days": 180,
    "all": None,
}

REQUIRED_COLUMNS = {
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


def db_connection():
    conn = sqlite3.connect(DATABASE_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_database():
    with db_connection() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('Admin', 'Analyst')),
                created_at TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS activity_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                time TEXT NOT NULL,
                user TEXT NOT NULL,
                role TEXT NOT NULL,
                action TEXT NOT NULL,
                section TEXT NOT NULL,
                details TEXT NOT NULL
            )
            """
        )
        conn.execute(
            """
            UPDATE activity_log
            SET section = 'Authentication'
            WHERE section = 'Security'
              AND action IN ('Logged in', 'Logged out', 'Signed up')
            """
        )

        seed_users = [
            (ADMIN_DISPLAY_NAME, ADMIN_EMAIL, ADMIN_PASSWORD, "Admin"),
            ("Nora Analyst", "analyst@demo.com", "analyst123", "Analyst"),
        ]
        for name, email, password, role in seed_users:
            existing = conn.execute(
                "SELECT id FROM users WHERE email = ?",
                (email,),
            ).fetchone()
            if existing:
                continue

            conn.execute(
                """
                INSERT INTO users (name, email, password_hash, role, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    name,
                    email,
                    generate_password_hash(password),
                    role,
                    datetime.now().isoformat(timespec="seconds"),
                ),
            )


def current_account():
    account = session.get("account")
    if not account:
        return {
            "name": "Guest viewer",
            "email": "",
            "role": "Viewer",
        }
    return account


def refresh_session_account_from_db() -> dict:
    account = current_account()
    email = account.get("email", "").strip().lower()
    if account["role"] == "Viewer" or not email:
        return account

    with db_connection() as conn:
        user = conn.execute(
            "SELECT name, email, role FROM users WHERE lower(email) = ?",
            (email,),
        ).fetchone()

    if not user:
        session.pop("account", None)
        return current_account()

    refreshed_account = {
        "name": user["name"],
        "email": user["email"],
        "role": user["role"],
    }
    session["account"] = refreshed_account
    return refreshed_account


def public_account(account: dict) -> dict:
    return {
        "name": account.get("name", "Guest viewer"),
        "email": account.get("email", ""),
        "role": account.get("role", "Viewer"),
    }


def write_activity_log(
    action: str,
    section: str,
    details: str,
    account: Optional[dict] = None,
    conn: Optional[sqlite3.Connection] = None,
) -> None:
    account = account or current_account()
    if not is_important_activity(action):
        return

    values = (
        datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        account.get("name", "Guest viewer"),
        account.get("role", "Viewer"),
        action,
        section,
        details,
    )

    if conn is not None:
        conn.execute(
            """
            INSERT INTO activity_log (time, user, role, action, section, details)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            values,
        )
        return

    with db_connection() as activity_conn:
        activity_conn.execute(
            """
            INSERT INTO activity_log (time, user, role, action, section, details)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            values,
        )


def inferred_signup_role(email: str, password: str) -> str:
    if email == ADMIN_EMAIL and password == ADMIN_PASSWORD:
        return "Admin"
    return "Analyst"


PASSWORD_RULE_MESSAGE = (
    "Password must be at least 8 characters and include 1 uppercase letter, "
    "1 number, and 1 symbol."
)
NAME_RULE_MESSAGE = "Name can contain letters and spaces only."


def is_strong_password(password: str) -> bool:
    return bool(
        len(password) >= 8
        and re.search(r"[A-Z]", password)
        and re.search(r"\d", password)
        and re.search(r"[^A-Za-z0-9]", password)
    )


def is_valid_name(name: str) -> bool:
    return bool(name.strip()) and all(char.isalpha() or char.isspace() for char in name)


def train_model_in_memory():
    from train_model import create_features, encode_categorical_columns, time_based_split
    from sklearn.preprocessing import StandardScaler

    raw_df = load_dataset()
    feature_df = create_features(raw_df)
    encoded_df = encode_categorical_columns(feature_df)

    if encoded_df.empty:
        raise ValueError("Dataset became empty after feature engineering.")

    feature_columns = [
        col for col in encoded_df.columns
        if col not in {"date", "sales"}
    ]

    train_df, _ = time_based_split(encoded_df, train_ratio=0.8)

    X = train_df[feature_columns]
    y = train_df["sales"]

    scaler = StandardScaler()
    X_scaled = scaler.fit_transform(X)

    model = Ridge(alpha=50.0)
    model.fit(X_scaled, y)

    return model, scaler, feature_columns


def load_trained_model():
    global MODEL_CACHE

    if MODEL_CACHE is not None:
        return MODEL_CACHE

    if not os.path.exists(BEST_MODEL_PATH):
        MODEL_CACHE = train_model_in_memory()
        return MODEL_CACHE

    try:
        model = joblib.load(BEST_MODEL_PATH)
        scaler = joblib.load(SCALER_PATH)
        feature_columns = joblib.load(FEATURES_PATH)
    except Exception:
        MODEL_CACHE = train_model_in_memory()
        return MODEL_CACHE

    MODEL_CACHE = (model, scaler, feature_columns)
    return MODEL_CACHE


def load_dataset() -> pd.DataFrame:
    global DATASET_CACHE

    if DATASET_CACHE is not None:
        return DATASET_CACHE.copy()

    df = pd.read_csv(DATA_PATH)

    missing = REQUIRED_COLUMNS.difference(df.columns)
    if missing:
        raise ValueError(f"Missing required columns: {sorted(list(missing))}")

    df["date"] = pd.to_datetime(df["date"])
    DATASET_CACHE = df.sort_values("date").reset_index(drop=True)
    return DATASET_CACHE.copy()


def actual_data_cutoff(df: pd.DataFrame) -> pd.Timestamp:
    today = pd.Timestamp(datetime.now().date())
    max_dataset_date = df["date"].max()
    return min(today, max_dataset_date)


def apply_filters(
    df: pd.DataFrame,
    country: Optional[str] = None,
    industry: Optional[str] = None,
    product: Optional[str] = None,
    time_window: str = "last_30_days",
) -> pd.DataFrame:
    filtered = df.copy()

    if not filtered.empty:
        filtered = filtered[filtered["date"] <= actual_data_cutoff(filtered)]

    if country and country != "All":
        filtered = filtered[filtered["country"] == country]

    if industry and industry != "All":
        filtered = filtered[filtered["industry"] == industry]

    if product and product != "All":
        filtered = filtered[filtered["product"] == product]

    days = TIME_WINDOWS.get(time_window, 30)

    if days is not None and not filtered.empty:
        max_date = filtered["date"].max()
        min_date = max_date - pd.Timedelta(days=days - 1)
        filtered = filtered[filtered["date"] >= min_date]

    return filtered.sort_values("date").reset_index(drop=True)


def get_filter_options(df: pd.DataFrame) -> dict:
    products_by_industry = {
        industry: sorted(group["product"].dropna().unique().tolist())
        for industry, group in df.groupby("industry")
    }

    return {
        "countries": ["All"] + sorted(df["country"].dropna().unique().tolist()),
        "industries": ["All"] + sorted(df["industry"].dropna().unique().tolist()),
        "products": ["All"] + sorted(df["product"].dropna().unique().tolist()),
        "products_by_industry": products_by_industry,
        "time_windows": [
            {"value": "last_30_days", "label": "Last month"},
            {"value": "last_60_days", "label": "Last 2 months"},
            {"value": "last_90_days", "label": "Last 3 months"},
            {"value": "last_180_days", "label": "Last 6 months"},
            {"value": "all", "label": "All time"},
        ],
    }


def build_overview(filtered: pd.DataFrame) -> dict:
    if filtered.empty:
        return {
            "total_sales": 0,
            "total_products": 0,
            "avg_daily_sales": 0,
            "total_rows": 0,
        }

    grouped_daily = filtered.groupby("date", as_index=False)["sales"].sum()

    return {
        "total_sales": round(float(filtered["sales"].sum()), 2),
        "total_products": int(filtered["product"].nunique()),
        "avg_daily_sales": round(float(grouped_daily["sales"].mean()), 2),
        "total_rows": int(len(filtered)),
    }


def build_daily_sales(filtered: pd.DataFrame) -> list[dict]:
    if filtered.empty:
        return []

    grouped = (
        filtered.groupby("date", as_index=False)["sales"]
        .sum()
        .sort_values("date")
        .reset_index(drop=True)
    )

    return [
        {
            "date": row["date"].strftime("%Y-%m-%d"),
            "sales": round(float(row["sales"]), 2),
        }
        for _, row in grouped.iterrows()
    ]


def automatic_report_month(df: pd.DataFrame) -> tuple[pd.Timestamp, pd.Timestamp, str]:
    today = pd.Timestamp(datetime.now().date())
    target_month = today.replace(day=1)

    if today.day <= 20:
        target_month = target_month - pd.DateOffset(months=1)

    if not df.empty:
        latest_month = df["date"].max().replace(day=1)
        if target_month > latest_month:
            target_month = latest_month

    start_date = target_month
    is_current_month = target_month.year == today.year and target_month.month == today.month
    end_date = today if is_current_month else target_month + pd.offsets.MonthEnd(0)

    if not df.empty:
        end_date = min(end_date, df["date"].max())

    period_label = target_month.strftime("%B %Y")
    return start_date, end_date, period_label


def filter_daily_report_month(filtered: pd.DataFrame) -> tuple[pd.DataFrame, str, str]:
    if filtered.empty:
        _, _, period_label = automatic_report_month(filtered)
        return filtered, period_label, "No daily sales data is available for the selected filters."

    start_date, end_date, period_label = automatic_report_month(filtered)
    report_df = filtered[(filtered["date"] >= start_date) & (filtered["date"] <= end_date)]
    note = f"Showing daily sales from {start_date.strftime('%B %d, %Y')} to {end_date.strftime('%B %d, %Y')}."
    return report_df, period_label, note


def build_budget_summary(filtered: pd.DataFrame) -> dict:
    if filtered.empty:
        return {
            "scope": "No matching data",
            "current_ad_spend": 0,
            "suggested_ad_spend": 0,
            "budget_delta": 0,
            "budget_delta_percent": 0,
            "action": "Do not spend",
            "risk_level": "Critical",
            "reason": "No filtered data is available, so advertising should stay paused.",
            "total_sales": 0,
            "estimated_net_profit": 0,
            "profit_margin_percent": 0,
            "sales_per_ad_dollar": 0,
            "ad_spend_per_sale": 0,
            "ad_spend_recommendation_percent": 0,
            "product_investment_budget": 0,
            "product_units_to_buy": 0,
            "product_investment_action": "Do not buy",
            "product_investment_reason": "No filtered demand is available, so product buying should stay paused.",
            "countries_count": 0,
            "industries_count": 0,
            "products_count": 0,
        }

    total_sales = float(filtered["sales"].sum())
    current_ad_spend = float(filtered["ad_spend"].sum())
    date_count = max(int(filtered["date"].nunique()), 1)
    avg_daily_units = total_sales / date_count
    estimated_gross_profit = total_sales * ESTIMATED_PROFIT_PER_SALE
    estimated_net_profit = estimated_gross_profit - current_ad_spend
    profit_margin = (
        (estimated_net_profit / estimated_gross_profit) * 100
        if estimated_gross_profit
        else 0
    )
    sales_per_ad_dollar = total_sales / current_ad_spend if current_ad_spend else 0
    ad_spend_per_sale = current_ad_spend / total_sales if total_sales else 0

    countries_count = int(filtered["country"].nunique())
    industries_count = int(filtered["industry"].nunique())
    products_count = int(filtered["product"].nunique())

    if countries_count == 1 and industries_count == 1 and products_count == 1:
        scope = "Single country, category, and product"
    elif countries_count == 1 and industries_count == 1:
        scope = "Single country and category"
    elif countries_count == 1:
        scope = "Single country"
    elif industries_count == 1:
        scope = "Single category across countries"
    elif products_count == 1:
        scope = "Single product across markets"
    else:
        scope = "All selected markets"

    if estimated_net_profit <= 0 or profit_margin < 8 or sales_per_ad_dollar < 1.2:
        risk_level = "Critical" if estimated_net_profit <= 0 else "High"
        action = "Reduce or pause spend"
        suggested_multiplier = 0 if estimated_net_profit <= 0 else 0.65
        reason = "The filtered slice is not producing enough estimated profit for the current ad spend."
    elif profit_margin < 16 or sales_per_ad_dollar < 1.8:
        risk_level = "Moderate"
        action = "Hold spend"
        suggested_multiplier = 1.0
        reason = "Returns are positive but not strong enough to justify adding more budget."
    elif profit_margin >= 24 and sales_per_ad_dollar >= 2.4:
        risk_level = "Low"
        action = "Increase spend"
        suggested_multiplier = 1.2
        reason = "The filtered slice has strong profitability and efficient sales per ad dollar."
    else:
        risk_level = "Low"
        action = "Test a small increase"
        suggested_multiplier = 1.1
        reason = "The numbers support a controlled budget test, not an aggressive push."

    suggested_ad_spend = current_ad_spend * suggested_multiplier
    budget_delta = suggested_ad_spend - current_ad_spend
    budget_delta_percent = (
        (budget_delta / current_ad_spend) * 100
        if current_ad_spend
        else 0
    )
    ad_spend_recommendation_percent = (
        (suggested_ad_spend / current_ad_spend) * 100
        if current_ad_spend
        else 0
    )

    if risk_level in {"Critical", "High"}:
        product_coverage_days = 7
        product_investment_action = "Do not buy lots"
        product_investment_reason = "Profit or ad efficiency is weak for this filter, so keep product buying conservative."
    elif risk_level == "Moderate":
        product_coverage_days = 14
        product_investment_action = "Buy carefully"
        product_investment_reason = "Demand exists, but the profit cushion is limited. Buy enough for short coverage, not a large stock build."
    elif profit_margin >= 24 and sales_per_ad_dollar >= 2.4:
        product_coverage_days = 30
        product_investment_action = "Buy more stock"
        product_investment_reason = "Filtered profit and ad efficiency are strong, so this selection can support a deeper product buy."
    else:
        product_coverage_days = 21
        product_investment_action = "Buy a moderate amount"
        product_investment_reason = "The filter is profitable, but the recommendation stays moderate until demand is stronger."

    product_units_to_buy = avg_daily_units * product_coverage_days
    product_investment_budget = product_units_to_buy * ESTIMATED_PRODUCT_COST_PER_UNIT

    return {
        "scope": scope,
        "current_ad_spend": round(current_ad_spend, 2),
        "suggested_ad_spend": round(suggested_ad_spend, 2),
        "budget_delta": round(budget_delta, 2),
        "budget_delta_percent": round(budget_delta_percent, 2),
        "action": action,
        "risk_level": risk_level,
        "reason": reason,
        "total_sales": round(total_sales, 2),
        "estimated_net_profit": round(estimated_net_profit, 2),
        "profit_margin_percent": round(profit_margin, 2),
        "sales_per_ad_dollar": round(sales_per_ad_dollar, 2),
        "ad_spend_per_sale": round(ad_spend_per_sale, 2),
        "ad_spend_recommendation_percent": round(ad_spend_recommendation_percent, 2),
        "product_investment_budget": round(product_investment_budget, 2),
        "product_units_to_buy": int(round(product_units_to_buy)),
        "product_investment_action": product_investment_action,
        "product_investment_reason": product_investment_reason,
        "countries_count": countries_count,
        "industries_count": industries_count,
        "products_count": products_count,
    }


def bounded_score(value: float, low: float = 0, high: float = 100) -> float:
    return round(float(np.clip(value, low, high)), 2)


def percent_change(first_value: float, last_value: float) -> float:
    first = float(first_value or 0)
    last = float(last_value or 0)
    if abs(first) < 1e-9:
        return 0 if abs(last) < 1e-9 else 100
    return ((last - first) / abs(first)) * 100


def score_from_growth(growth: float) -> float:
    return bounded_score(50 + float(growth) * 1.8)


def score_from_ratio(value: float, target: float) -> float:
    if target <= 0:
        return 0
    return bounded_score((float(value or 0) / target) * 100)


def score_label(score: float, bands: list[tuple[float, str]]) -> str:
    for threshold, label in bands:
        if score >= threshold:
            return label
    return bands[-1][1]


def risk_from_confidence(confidence: float) -> str:
    if confidence >= 75:
        return "Low"
    if confidence >= 55:
        return "Medium"
    return "High"


def trend_stability_score(daily: pd.DataFrame, column: str) -> float:
    if daily.empty or column not in daily or len(daily) < 3:
        return 35
    values = daily[column].astype(float)
    mean_value = max(abs(float(values.mean())), 1)
    coefficient_variation = float(values.std(ddof=1) or 0) / mean_value
    return bounded_score(100 - coefficient_variation * 55)


def build_optimization_daily(filtered: pd.DataFrame) -> pd.DataFrame:
    if filtered.empty:
        return pd.DataFrame(columns=[
            "date",
            "sales",
            "revenue",
            "profit",
            "ad_spend",
            "visits",
            "conversion_rate",
            "search_interest",
            "social_mentions",
        ])

    daily = (
        filtered.groupby("date", as_index=False)
        .agg(
            sales=("sales", "sum"),
            ad_spend=("ad_spend", "sum"),
            visits=("website_visits", "sum"),
            search_interest=("search_interest", "mean"),
            social_mentions=("social_mentions", "sum"),
        )
        .sort_values("date")
        .reset_index(drop=True)
    )
    daily["revenue"] = daily["sales"] * ESTIMATED_PROFIT_PER_SALE
    daily["profit"] = daily["revenue"] - daily["ad_spend"]
    daily["conversion_rate"] = np.where(
        daily["visits"] > 0,
        daily["sales"] / daily["visits"],
        0,
    )
    return daily


def train_profit_forecaster(daily: pd.DataFrame) -> tuple[Optional[LinearRegression], float, float]:
    if daily.empty or len(daily) < 3:
        return None, 0, 100

    features = daily[["ad_spend", "visits", "conversion_rate"]].astype(float)
    target = daily["sales"].astype(float)
    model = LinearRegression()
    model.fit(features, target)
    predictions = model.predict(features)
    mae = float(np.mean(np.abs(target - predictions)))
    mape = float(np.mean(np.abs((target - predictions) / np.maximum(np.abs(target), 1))) * 100)
    return model, mae, mape


def predict_profit_scenario(
    model: Optional[LinearRegression],
    current_ad_spend: float,
    current_visits: float,
    current_conversion: float,
    profit_per_sale: float,
    lift_percent: float,
    context: Optional[dict] = None,
) -> dict:
    context = context or {}
    spend_multiplier = 1 + (lift_percent / 100)
    spend = max(current_ad_spend * spend_multiplier, 0)
    momentum_score = float(context.get("momentum_score", 50))
    profit_margin = float(context.get("profit_margin", 15))
    inventory_days = float(context.get("inventory_days", 45))
    demand_growth = float(context.get("demand_growth", 0))
    conversion_growth = float(context.get("conversion_growth", 0))
    ad_efficiency = float(context.get("ad_efficiency", 1.5))
    profit_per_ad = float(context.get("profit_per_ad", 1.0))
    model_ad_response = float(context.get("model_ad_response", 0))
    ad_efficiency_score = np.clip((ad_efficiency - 1.1) / 2.2, 0, 1)
    profit_efficiency_score = np.clip(profit_per_ad / 3.5, 0, 1)

    if lift_percent > 0:
        # Each filtered slice gets its own response curve. Strong demand and margin
        # allow profitable scaling for longer; weak slices saturate earlier.
        response_strength = np.clip(
            0.12
            + (momentum_score / 100) * 0.25
            + (profit_margin / 100) * 0.28
            + (max(demand_growth, -30) / 100) * 0.18
            + ad_efficiency_score * 0.22
            + profit_efficiency_score * 0.12
            + max(model_ad_response, 0) * 0.08
            - max(-model_ad_response, 0) * 0.55,
            0.08,
            0.86,
        )
        saturation_onset = np.clip(
            6
            + (momentum_score * 0.22)
            + (profit_margin * 0.16)
            + (max(conversion_growth, -25) * 0.16)
            + (ad_efficiency_score * 10)
            + (profit_efficiency_score * 8)
            - (max(-model_ad_response, 0) * 55),
            8,
            52,
        )
        saturation_drag = max(lift_percent - saturation_onset, 0)
        saturation_curve = 1 + (saturation_drag * (0.020 + max(0, 35 - profit_margin) * 0.00045))
        visit_lift = lift_percent * response_strength / saturation_curve
    else:
        visit_lift = max(lift_percent, -70) * 0.62
    predicted_visits = max(current_visits * (1 + visit_lift / 100), 0)
    conversion_drag = max(lift_percent - max(6, momentum_score * 0.16), 0) * (
        0.0045 + max(0, 22 - profit_margin) * 0.00022
    )
    predicted_conversion = max(current_conversion * (1 - conversion_drag), 0.0001)
    baseline_units = max(current_visits * current_conversion, 0)
    demand_units = max(predicted_visits * predicted_conversion, 0)

    if model is not None:
        feature_row = pd.DataFrame([{
            "ad_spend": spend,
            "visits": predicted_visits,
            "conversion_rate": predicted_conversion,
        }])
        model_units = max(float(model.predict(feature_row)[0]), 0)
        model_weight = np.clip(
            0.10
            + max(model_ad_response, 0) * 0.18
            - max(-model_ad_response, 0) * 0.08,
            0.06,
            0.32,
        )
        units = (model_units * model_weight) + (demand_units * (1 - model_weight))
    else:
        units = demand_units

    if lift_percent > 0:
        saturation_onset = np.clip(
            6
            + (momentum_score * 0.22)
            + (profit_margin * 0.16)
            + (max(conversion_growth, -25) * 0.16)
            + (ad_efficiency_score * 10)
            + (profit_efficiency_score * 8)
            - (max(-model_ad_response, 0) * 55),
            8,
            52,
        )
        saturation_discount = max(
            0.38,
            1 - (max(lift_percent - saturation_onset, 0) * (
                0.012
                + max(0, 28 - profit_margin) * 0.00035
                + max(-model_ad_response, 0) * 0.018
            )),
        )
        stock_pressure = max(0, (38 - inventory_days) / 38) * max(lift_percent - 8, 0) / 42
        saturation_discount *= max(0.55, 1 - stock_pressure)
        units *= saturation_discount
    else:
        units = max(units, baseline_units * max(0.25, spend_multiplier * 0.88))

    revenue = units * profit_per_sale
    extra_spend = max(spend - current_ad_spend, 0)
    saturation_threshold = np.clip(
        8
        + (momentum_score * 0.15)
        + (profit_margin * 0.15)
        + (ad_efficiency_score * 8)
        + (profit_efficiency_score * 6)
        - (max(-model_ad_response, 0) * 50),
        8,
        42,
    )
    saturation_cost = extra_spend * (max(lift_percent - saturation_threshold, 0) / 100) * (
        0.35 + max(0, 26 - profit_margin) * 0.018
    )
    profit = revenue - spend - saturation_cost
    roas = revenue / spend if spend else 0
    return {
        "lift_percent": round(float(lift_percent), 2),
        "spend": round(float(spend), 2),
        "revenue": round(float(revenue), 2),
        "profit": round(float(profit), 2),
        "roas": round(float(roas), 2),
        "units_sold": int(round(units)),
        "saturation_cost": round(float(saturation_cost), 2),
    }


def add_marginal_metrics(scenarios: list[dict]) -> list[dict]:
    previous = None
    for scenario in scenarios:
        if previous and scenario["spend"] > previous["spend"]:
            additional_spend = scenario["spend"] - previous["spend"]
            marginal_roas = (scenario["revenue"] - previous["revenue"]) / additional_spend
            marginal_profit = (scenario["profit"] - previous["profit"]) / additional_spend
        else:
            marginal_roas = scenario["roas"]
            marginal_profit = 0

        scenario["marginal_roas"] = round(float(marginal_roas), 2)
        scenario["marginal_profit"] = round(float(marginal_profit), 2)
        if marginal_profit >= 0.35:
            scenario["zone"] = "Growth Zone"
        elif marginal_profit >= 0:
            scenario["zone"] = "Optimal Zone"
        else:
            scenario["zone"] = "Saturation Zone"
        previous = scenario
    return scenarios


def forecast_periods_from_scenario(best_scenario: dict, daily: pd.DataFrame, inventory: dict) -> list[dict]:
    current_days = max(int(daily["date"].nunique()) if not daily.empty else 1, 1)
    daily_revenue = best_scenario["revenue"] / current_days
    daily_profit = best_scenario["profit"] / current_days
    daily_units = best_scenario["units_sold"] / current_days
    current_inventory = float(inventory.get("current_inventory", 0))

    forecasts = []
    for horizon in OPTIMIZATION_FORECAST_HORIZONS:
        sales = daily_units * horizon
        forecasts.append({
            "horizon_days": horizon,
            "revenue": round(daily_revenue * horizon, 2),
            "profit": round(daily_profit * horizon, 2),
            "sales": int(round(sales)),
            "inventory": int(round(max(current_inventory - sales, 0))),
        })
    return forecasts


def build_profit_optimization_engine(filtered: pd.DataFrame, budget_summary: dict) -> dict:
    daily = build_optimization_daily(filtered)
    if filtered.empty or daily.empty:
        empty_inventory = {
            "current_inventory": 0,
            "predicted_sales": 0,
            "days_until_stockout": 0,
            "stockout_risk": "High",
            "recommended_reorder_quantity": 0,
            "inventory_status": "No data",
        }
        return {
            "model_type": "Linear Regression",
            "confidence_score": 0,
            "risk_level": "High",
            "recommended_action": "Stop Scaling",
            "recommended_lift_percent": 0,
            "expected_profit_gain": 0,
            "trend_momentum": {"score": 0, "label": "Declining"},
            "opportunity": {"score": 0, "label": "Weak"},
            "inventory": empty_inventory,
            "scenarios": [],
            "recommended_scenario": {},
            "current_scenario": {},
            "aggressive_scenario": {},
            "saturation_point": None,
            "reasons": ["No matching historical data is available."],
            "recommendation_text": "No optimization recommendation can be produced without data.",
            "forecasts": [],
        }

    model, model_mae, model_mape = train_profit_forecaster(daily)
    total_sales = float(filtered["sales"].sum())
    total_ad_spend = float(filtered["ad_spend"].sum())
    total_visits = float(filtered["website_visits"].sum())
    profit_per_sale = ESTIMATED_PROFIT_PER_SALE
    current_conversion = total_sales / total_visits if total_visits else 0

    midpoint = max(len(daily) // 2, 1)
    early = daily.iloc[:midpoint]
    late = daily.iloc[midpoint:]
    sales_growth = percent_change(early["sales"].mean(), late["sales"].mean())
    demand_growth = percent_change(early["search_interest"].mean(), late["search_interest"].mean())
    conversion_growth = percent_change(early["conversion_rate"].mean(), late["conversion_rate"].mean())
    revenue_growth = percent_change(early["revenue"].mean(), late["revenue"].mean())
    trend_momentum_score = bounded_score(
        0.40 * score_from_growth(sales_growth)
        + 0.30 * score_from_growth(demand_growth)
        + 0.20 * score_from_growth(conversion_growth)
        + 0.10 * score_from_growth(revenue_growth)
    )
    estimated_gross_profit = total_sales * profit_per_sale
    estimated_net_profit = estimated_gross_profit - total_ad_spend
    profit_margin = (estimated_net_profit / estimated_gross_profit) * 100 if estimated_gross_profit else 0
    ad_efficiency = total_sales / total_ad_spend if total_ad_spend else 0
    profit_per_ad = estimated_net_profit / total_ad_spend if total_ad_spend else 0
    raw_model_ad_response = float(model.coef_[0]) if model is not None and hasattr(model, "coef_") else 0
    model_ad_response = float(np.tanh(raw_model_ad_response * 12))
    current_days = max(int(daily["date"].nunique()), 1)
    avg_daily_units = total_sales / current_days
    estimated_inventory_days = 45 if avg_daily_units > 0 else 0
    scenario_context = {
        "momentum_score": trend_momentum_score,
        "profit_margin": profit_margin,
        "inventory_days": estimated_inventory_days,
        "demand_growth": demand_growth,
        "conversion_growth": conversion_growth,
        "ad_efficiency": ad_efficiency,
        "profit_per_ad": profit_per_ad,
        "model_ad_response": model_ad_response,
    }

    scenarios = [
        predict_profit_scenario(
            model,
            total_ad_spend,
            total_visits,
            current_conversion,
            profit_per_sale,
            lift,
            scenario_context,
        )
        for lift in OPTIMIZATION_SCENARIO_LIFTS
    ]
    scenarios = add_marginal_metrics(scenarios)
    current_scenario = next((item for item in scenarios if item["lift_percent"] == 0), scenarios[0])
    profitable_scenarios = [
        item for item in scenarios
        if item["profit"] >= current_scenario["profit"] and item["zone"] != "Saturation Zone"
    ]
    best_scenario = max(
        profitable_scenarios or scenarios,
        key=lambda item: (item["profit"], -abs(item["lift_percent"])),
    )
    aggressive_scenario = next((item for item in scenarios if item["lift_percent"] == 50), scenarios[-1])
    saturation = next((item for item in scenarios if item["zone"] == "Saturation Zone"), None)

    trend_momentum = {
        "score": trend_momentum_score,
        "label": score_label(trend_momentum_score, [
            (85, "Exploding"),
            (65, "Growing"),
            (45, "Stable"),
            (0, "Declining"),
        ]),
    }

    conversion_rate = current_conversion * 100
    demand_score = score_from_growth(demand_growth)
    current_inventory = max(avg_daily_units * 45, avg_daily_units * 12 + best_scenario["units_sold"] * 0.25)
    predicted_30_day_sales = (best_scenario["units_sold"] / current_days) * 30
    days_until_stockout = current_inventory / max(predicted_30_day_sales / 30, 0.01)
    stockout_risk = "High" if days_until_stockout < 21 else "Medium" if days_until_stockout < 45 else "Low"
    inventory_readiness = 100 if stockout_risk == "Low" else 65 if stockout_risk == "Medium" else 25
    inventory = {
        "current_inventory": int(round(current_inventory)),
        "predicted_sales": int(round(predicted_30_day_sales)),
        "days_until_stockout": int(round(days_until_stockout)),
        "stockout_risk": stockout_risk,
        "recommended_reorder_quantity": int(round(max(predicted_30_day_sales * 1.35 - current_inventory, 0))),
        "inventory_status": "Healthy" if stockout_risk == "Low" else "Watch" if stockout_risk == "Medium" else "Constrained",
    }

    for scenario in scenarios:
        scenario_30_day_sales = (float(scenario["units_sold"]) / current_days) * 30
        scenario_stockout_days = current_inventory / max(scenario_30_day_sales / 30, 0.01)
        scenario_stockout_risk = (
            "High" if scenario_stockout_days < 21
            else "Medium" if scenario_stockout_days < 45
            else "Low"
        )
        scenario["profit_gain"] = round(float(scenario["profit"] - current_scenario["profit"]), 2)
        scenario["spend_delta"] = round(float(scenario["spend"] - current_scenario["spend"]), 2)
        scenario["predicted_30_day_sales"] = int(round(scenario_30_day_sales))
        scenario["days_until_stockout"] = int(round(scenario_stockout_days))
        scenario["stockout_risk"] = scenario_stockout_risk
        scenario["inventory_status"] = (
            "Healthy" if scenario_stockout_risk == "Low"
            else "Watch" if scenario_stockout_risk == "Medium"
            else "Constrained"
        )
        scenario["recommended_reorder_quantity"] = int(round(max(scenario_30_day_sales * 1.35 - current_inventory, 0)))

    opportunity_score = bounded_score(
        0.30 * score_from_growth(sales_growth)
        + 0.25 * score_from_ratio(profit_margin, 30)
        + 0.20 * score_from_ratio(conversion_rate, 8)
        + 0.15 * demand_score
        + 0.10 * inventory_readiness
    )
    opportunity = {
        "score": opportunity_score,
        "label": score_label(opportunity_score, [
            (90, "Exceptional"),
            (75, "Strong"),
            (50, "Moderate"),
            (0, "Weak"),
        ]),
    }

    data_volume_score = min(100, len(filtered) * 1.8)
    freshness_days = max((datetime.now() - pd.to_datetime(filtered["date"]).max()).days, 0)
    freshness_score = bounded_score(100 - min(freshness_days, 90))
    stability = trend_stability_score(daily, "profit")
    prediction_score = bounded_score(100 - min(model_mape, 100))
    confidence = bounded_score(
        0.30 * data_volume_score
        + 0.25 * stability
        + 0.25 * prediction_score
        + 0.20 * freshness_score
    )
    risk_level = risk_from_confidence(confidence)

    expected_profit_gain = best_scenario["profit"] - current_scenario["profit"]
    if best_scenario["lift_percent"] > 20 and expected_profit_gain > 0 and confidence >= 75 and inventory["stockout_risk"] != "High":
        action = "Strong Scale"
    elif best_scenario["lift_percent"] > 0 and expected_profit_gain > 0 and confidence >= 55:
        action = "Test Increase"
    elif best_scenario["lift_percent"] < 0 or expected_profit_gain < 0:
        action = "Reduce Spend"
    elif current_scenario["zone"] == "Saturation Zone":
        action = "Stop Scaling"
    else:
        action = "Maintain"

    reasons = [
        f"Profit margin is {round(profit_margin, 1)}%.",
        f"Trend momentum is {trend_momentum['score']}/100 from sales, demand, conversion, and revenue growth.",
        f"Marginal profit at the recommended scenario is {best_scenario['marginal_profit']}.",
        f"Prediction error is approximately {round(model_mape, 1)}% on the historical fit.",
        f"Inventory status is {inventory['inventory_status']} with {inventory['days_until_stockout']} estimated days until stockout.",
    ]
    if saturation:
        reasons.append(f"Further spending beyond +{int(saturation['lift_percent'])}% is likely to reduce profitability.")

    recommendation_text = (
        f"Based on historical performance, changing spend by {int(best_scenario['lift_percent'])}% "
        f"is expected to generate {round(expected_profit_gain, 2)} additional profit with "
        f"{int(round(confidence))}% confidence."
    )

    return {
        "model_type": "Linear Regression",
        "confidence_score": int(round(confidence)),
        "risk_level": risk_level,
        "recommended_action": action,
        "recommended_lift_percent": int(round(best_scenario["lift_percent"])),
        "expected_profit_gain": round(expected_profit_gain, 2),
        "trend_momentum": trend_momentum,
        "opportunity": opportunity,
        "inventory": inventory,
        "scenarios": scenarios,
        "recommended_scenario": best_scenario,
        "current_scenario": current_scenario,
        "aggressive_scenario": aggressive_scenario,
        "saturation_point": saturation,
        "reasons": reasons,
        "recommendation_text": recommendation_text,
        "forecasts": forecast_periods_from_scenario(best_scenario, daily, inventory),
        "diagnostics": {
            "historical_rows": int(len(filtered)),
            "trend_stability": stability,
            "model_mae": round(model_mae, 2),
            "model_mape": round(model_mape, 2),
            "ad_efficiency": round(ad_efficiency, 2),
            "profit_per_ad": round(profit_per_ad, 2),
            "model_ad_response": round(model_ad_response, 3),
            "data_freshness_days": int(freshness_days),
            "analysis_days": current_days,
        },
    }


def top_products(filtered: pd.DataFrame, limit: Optional[int] = 10) -> list[dict]:
    if filtered.empty:
        return []

    country_scope = filtered["country"].iloc[0] if filtered["country"].nunique() == 1 else "All"
    industry_scope = filtered["industry"].iloc[0] if filtered["industry"].nunique() == 1 else "All"

    grouped = (
        filtered.groupby("product", as_index=False)
        .agg(
            total_sales=("sales", "sum"),
            avg_sales=("sales", "mean"),
            total_visits=("website_visits", "sum"),
            total_mentions=("social_mentions", "sum"),
            total_search_interest=("search_interest", "sum"),
        )
        .sort_values("total_sales", ascending=False)
    )
    if limit is not None:
        grouped = grouped.head(limit)

    grouped = grouped.reset_index(drop=True)

    result = []

    for i, row in grouped.iterrows():
        result.append({
            "rank": i + 1,
            "country": country_scope,
            "industry": industry_scope,
            "product": row["product"],
            "total_sales": round(float(row["total_sales"]), 2),
            "avg_sales": round(float(row["avg_sales"]), 2),
            "total_visits": int(row["total_visits"]),
            "total_mentions": int(row["total_mentions"]),
            "total_search_interest": int(row["total_search_interest"]),
        })

    return result


def sales_breakdown_rows(filtered: pd.DataFrame, group_column: str) -> list[dict]:
    if filtered.empty:
        return []

    grouped = (
        filtered.groupby(group_column, as_index=False)["sales"]
        .sum()
        .sort_values("sales", ascending=False)
        .reset_index(drop=True)
    )

    return [
        {
            "label": str(row[group_column]),
            "value": round(float(row["sales"]), 2),
        }
        for _, row in grouped.iterrows()
    ]


def build_country_map_metrics(
    df: pd.DataFrame,
    country: str,
    industry: str,
    product: str,
    time_window: str,
) -> list[dict]:
    filtered = apply_filters(
        df,
        country=None if country == "All" else country,
        industry=None if industry == "All" else industry,
        product=None if product == "All" else product,
        time_window=time_window,
    )

    if filtered.empty:
        return []

    country_sales = (
        filtered.groupby("country", as_index=False)["sales"]
        .sum()
        .sort_values("sales", ascending=False)
        .reset_index(drop=True)
    )

    category_sales = (
        filtered.groupby(["country", "industry"], as_index=False)["sales"]
        .sum()
        .sort_values(["country", "sales"], ascending=[True, False])
        .drop_duplicates("country")
        .set_index("country")
    )

    max_sales = float(country_sales["sales"].max()) if not country_sales.empty else 0

    return [
        {
            "country": str(row["country"]),
            "sales": round(float(row["sales"]), 2),
            "sales_share": round((float(row["sales"]) / max_sales) * 100, 2) if max_sales else 0,
            "top_category": str(category_sales.loc[row["country"], "industry"])
            if row["country"] in category_sales.index
            else "All",
        }
        for _, row in country_sales.iterrows()
    ]


def build_sales_breakdowns(
    df: pd.DataFrame,
    country: str,
    industry: str,
    product: str,
    time_window: str,
) -> list[dict]:
    breakdowns = []

    if country == "All":
        country_view = apply_filters(
            df,
            country=None,
            industry=industry,
            product=product,
            time_window=time_window,
        )
        category_view = apply_filters(
            df,
            country=None,
            industry=industry,
            product=product,
            time_window=time_window,
        )
        product_view = apply_filters(
            df,
            country=None,
            industry=industry,
            product=product,
            time_window=time_window,
        )
        breakdowns.append({
            "kicker": "Countries",
            "title": "Total Sales by Country",
            "rows": sales_breakdown_rows(country_view, "country"),
        })
        breakdowns.append({
            "kicker": "Categories",
            "title": "Total Sales by Category",
            "rows": sales_breakdown_rows(category_view, "industry"),
        })
        breakdowns.append({
            "kicker": "Products",
            "title": "Total Sales by Product",
            "rows": sales_breakdown_rows(product_view, "product"),
        })
        return breakdowns

    if industry == "All":
        category_view = apply_filters(
            df,
            country=country,
            industry=None,
            product=product,
            time_window=time_window,
        )
        product_view = apply_filters(
            df,
            country=country,
            industry=None,
            product=product,
            time_window=time_window,
        )
        breakdowns.extend([
            {
                "kicker": "Categories",
                "title": "Total Sales by Category",
                "rows": sales_breakdown_rows(category_view, "industry"),
            },
            {
                "kicker": "Products",
                "title": "Total Sales by Product",
                "rows": sales_breakdown_rows(product_view, "product"),
            },
        ])
        return breakdowns

    product_view = apply_filters(
        df,
        country=country,
        industry=industry,
        product=product,
        time_window=time_window,
    )
    breakdowns.append({
        "kicker": "Products",
        "title": "Total Sales by Product",
        "rows": sales_breakdown_rows(product_view, "product"),
    })
    return breakdowns


def actual_sales_values(sales: pd.Series) -> list[float]:
    return [round(float(sale), 2) for sale in sales.tolist()]


def build_forecast_confidence_range(
    actual_sales: list[Optional[float]],
    predicted_sales: list[float],
    local_rmse: float,
    local_mape: float,
) -> tuple[list[Optional[float]], list[Optional[float]]]:
    lower: list[Optional[float]] = []
    upper: list[Optional[float]] = []
    forecast_index = 0
    first_forecast_index = next(
        (index for index, actual in enumerate(actual_sales) if actual is None),
        len(actual_sales),
    )
    trend_direction = 0
    direction_strength = 0.0

    if len(predicted_sales) >= 2:
        predicted_values = np.array(predicted_sales, dtype=float)
        trend_time = np.arange(len(predicted_values)).reshape(-1, 1)
        trend_model = LinearRegression()
        trend_model.fit(trend_time, predicted_values)
        trend_values = trend_model.predict(trend_time)
        trend_change = float(trend_values[-1] - trend_values[0])
        trend_scale = max(float(np.mean(predicted_values)), 1)
        normalized_change = trend_change / trend_scale
        flat_threshold = 0.015

        if normalized_change > flat_threshold:
            trend_direction = 1
        elif normalized_change < -flat_threshold:
            trend_direction = -1

        direction_strength = float(
            np.clip((abs(normalized_change) - flat_threshold) * 7, 0, 0.7)
        )

    for actual, prediction in zip(actual_sales, predicted_sales):
        if actual is not None:
            lower.append(None)
            upper.append(None)
            continue

        forecast_index += 1
        percentage_error = abs(float(prediction)) * (local_mape / 100)
        base_error = max(local_rmse, percentage_error, abs(float(prediction)) * 0.04)
        horizon_multiplier = 1 + (forecast_index * 0.02)
        margin = base_error * horizon_multiplier

        if trend_direction > 0:
            upper_margin = margin * (1 + direction_strength)
            lower_margin = margin * max(1 - (direction_strength * 0.5), 0.6)
        elif trend_direction < 0:
            lower_margin = margin * (1 + direction_strength)
            upper_margin = margin * max(1 - (direction_strength * 0.5), 0.6)
        else:
            lower_margin = margin
            upper_margin = margin

        lower.append(round(max(float(prediction) - lower_margin, 0), 2))
        upper.append(round(float(prediction) + upper_margin, 2))

    return lower, upper


def align_feature_columns(encoded_df: pd.DataFrame, feature_columns: list[str]) -> pd.DataFrame:
    aligned = encoded_df.copy()

    for col in feature_columns:
        if col not in aligned.columns:
            aligned[col] = 0

    return aligned.sort_values("date").reset_index(drop=True)


def forecast_dates_to_next_month_end(last_date: pd.Timestamp) -> pd.DatetimeIndex:
    first_forecast_date = last_date + pd.Timedelta(days=1)
    last_forecast_date = (first_forecast_date + pd.DateOffset(months=1)) + pd.offsets.MonthEnd(0)
    return pd.date_range(first_forecast_date, last_forecast_date, freq="D")


def pct_change(current: float, previous: float) -> float:
    if previous == 0:
        return 0
    return (current / previous) - 1


def seasonal_projection(
    history: pd.DataFrame,
    column: str,
    forecast_date: pd.Timestamp,
    horizon_index: int,
) -> float:
    values = history[column].astype(float).reset_index(drop=True)
    if values.empty:
        return 0

    recent_window = min(45, len(values))
    recent_values = values.tail(recent_window).reset_index(drop=True)
    recent_dates = history["date"].tail(recent_window).reset_index(drop=True)

    analog_window = min(30, len(values))
    analog_index = max(len(values) - analog_window, 0) + (horizon_index % analog_window)
    analog_value = float(values.iloc[min(analog_index, len(values) - 1)])

    weekday_mask = recent_dates.dt.weekday == forecast_date.weekday()
    same_weekday = recent_values[weekday_mask]
    weekday_value = float(same_weekday.tail(4).mean()) if not same_weekday.empty else float(recent_values.tail(7).mean())

    recent_mean = float(recent_values.tail(min(7, len(recent_values))).mean())

    if len(recent_values) >= 2:
        x = np.arange(len(recent_values)).reshape(-1, 1)
        trend_model = LinearRegression()
        trend_model.fit(x, recent_values.values)
        trend_value = float(trend_model.predict([[len(recent_values) + horizon_index]])[0])
    else:
        trend_value = float(recent_values.iloc[-1])

    projected = (
        0.45 * analog_value
        + 0.25 * weekday_value
        + 0.20 * trend_value
        + 0.10 * recent_mean
    )

    if column != "sales":
        projected = max(projected, 0)

    return float(projected)


def recent_sales_guardrail(history: pd.DataFrame, prediction: float) -> float:
    values = history["sales"].astype(float).tail(min(30, len(history))).reset_index(drop=True)
    if values.empty:
        return max(float(prediction), 0)

    recent_mean = float(values.mean())
    recent_std = float(values.std(ddof=1)) if len(values) > 1 else 0
    recent_min = float(values.min())
    recent_max = float(values.max())
    lower_bound = max(0, min(recent_min, recent_mean - (2.2 * recent_std)))
    upper_bound = max(recent_max, recent_mean + (2.2 * recent_std))
    return float(np.clip(prediction, lower_bound, upper_bound))


def build_forecast_feature_row(
    history: pd.DataFrame,
    forecast_date: pd.Timestamp,
    signal_overrides: Optional[dict[str, float]] = None,
) -> dict:
    latest = history.iloc[-1]
    signal_overrides = signal_overrides or {}
    sales = history["sales"].astype(float).tolist()
    search = history["search_interest"].astype(float).tolist()
    social = history["social_mentions"].astype(float).tolist()
    visits = history["website_visits"].astype(float).tolist()
    ad_spend = history["ad_spend"].astype(float).tolist()
    current_search = float(signal_overrides.get("search_interest", latest["search_interest"]))
    current_social = float(signal_overrides.get("social_mentions", latest["social_mentions"]))
    current_visits = float(signal_overrides.get("website_visits", latest["website_visits"]))
    current_ad_spend = float(signal_overrides.get("ad_spend", latest["ad_spend"]))

    return {
        "date": forecast_date,
        "country": latest["country"],
        "industry": latest["industry"],
        "product": latest["product"],
        "search_interest": current_search,
        "social_mentions": current_social,
        "website_visits": current_visits,
        "ad_spend": current_ad_spend,
        "sales": latest["sales"],
        "day_index": len(history) + 1,
        "weekday": forecast_date.weekday(),
        "month": forecast_date.month,
        "week_of_year": int(forecast_date.isocalendar().week),
        "weekday_sin": np.sin(2 * np.pi * forecast_date.weekday() / 7),
        "weekday_cos": np.cos(2 * np.pi * forecast_date.weekday() / 7),
        "day_sin_14": np.sin(2 * np.pi * (len(history) + 1) / 14),
        "day_cos_14": np.cos(2 * np.pi * (len(history) + 1) / 14),
        "day_sin_30": np.sin(2 * np.pi * (len(history) + 1) / 30),
        "day_cos_30": np.cos(2 * np.pi * (len(history) + 1) / 30),
        "sales_lag_1": sales[-1],
        "sales_lag_2": sales[-2],
        "sales_lag_3": sales[-3],
        "sales_rolling_mean_3": float(np.mean(sales[-3:])),
        "sales_rolling_mean_7": float(np.mean(sales[-7:])),
        "sales_rolling_std_3": float(np.std(sales[-3:], ddof=1)),
        "sales_growth_1": pct_change(sales[-1], sales[-2]),
        "sales_growth_3": pct_change(sales[-1], sales[-4]),
        "search_lag_1": search[-1],
        "social_lag_1": social[-1],
        "visits_lag_1": visits[-1],
        "ad_spend_lag_1": ad_spend[-1],
        "ad_spend_lag_2": ad_spend[-2],
        "ad_spend_lag_3": ad_spend[-3],
        "ad_spend_rolling_mean_3": float(np.mean(ad_spend[-3:])),
        "ad_spend_rolling_mean_7": float(np.mean(ad_spend[-7:])),
        "search_growth_1": pct_change(current_search, search[-1]),
        "social_growth_1": pct_change(current_social, social[-1]),
        "visits_growth_1": pct_change(current_visits, visits[-1]),
        "ad_spend_growth_1": pct_change(current_ad_spend, ad_spend[-1]),
        "engagement_ratio": current_social / current_visits if current_visits else 0,
        "search_to_visit_ratio": current_search / current_visits if current_visits else 0,
        "ad_efficiency_proxy": current_visits / current_ad_spend if current_ad_spend else 0,
        "sales_per_ad_dollar": sales[-1] / ad_spend[-1] if ad_spend[-1] else 0,
        "ad_spend_per_sale": ad_spend[-1] / sales[-1] if sales[-1] else 0,
        "ad_to_search_ratio": current_ad_spend / current_search if current_search else 0,
        "ad_to_visit_ratio": current_ad_spend / current_visits if current_visits else 0,
    }


def build_future_forecast(
    product_df: pd.DataFrame,
    model,
    scaler,
    feature_columns: list[str],
    create_features,
    encode_categorical_columns,
    calibration_offset: float = 0,
    ad_spend_multiplier: float = 1.0,
) -> dict:
    group_columns = ["country", "industry", "product"]
    labels_by_date: dict[pd.Timestamp, list[float]] = {}
    ad_spend_by_date: dict[pd.Timestamp, list[float]] = {}

    for _, group_df in product_df.sort_values(group_columns + ["date"]).groupby(group_columns):
        working_group = group_df.reset_index(drop=True).copy()
        working_group["sales"] = working_group["sales"].astype(float)
        source_history = working_group.copy()
        forecast_dates = forecast_dates_to_next_month_end(working_group["date"].max())

        for horizon_index, forecast_date in enumerate(forecast_dates):
            forecast_signals = {
                column: seasonal_projection(source_history, column, forecast_date, horizon_index)
                for column in ["search_interest", "social_mentions", "website_visits", "ad_spend"]
            }
            forecast_signals["ad_spend"] *= ad_spend_multiplier
            feature_row = pd.DataFrame([
                build_forecast_feature_row(working_group, forecast_date, forecast_signals)
            ])
            encoded_row = encode_categorical_columns(feature_row)
            aligned_row = align_feature_columns(encoded_row, feature_columns)
            row_features = aligned_row[feature_columns]
            if scaler is not None:
                row_features = scaler.transform(row_features)
            raw_prediction = float(model.predict(row_features)[0])
            prediction = max(raw_prediction + calibration_offset, 0)

            candidate = working_group.iloc[-1].copy()
            candidate["date"] = forecast_date
            candidate["sales"] = prediction
            for column, value in forecast_signals.items():
                candidate[column] = value

            working_group = pd.concat(
                [working_group, pd.DataFrame([candidate])],
                ignore_index=True,
            )

            labels_by_date.setdefault(forecast_date, []).append(prediction)
            ad_spend_by_date.setdefault(forecast_date, []).append(float(forecast_signals["ad_spend"]))

    labels = [
        forecast_date.strftime("%Y-%m-%d")
        for forecast_date in sorted(labels_by_date)
    ]
    predictions = [
        round(float(np.mean(labels_by_date[forecast_date])), 2)
        for forecast_date in sorted(labels_by_date)
    ]
    projected_ad_spend = [
        round(float(np.mean(ad_spend_by_date[forecast_date])), 2)
        for forecast_date in sorted(ad_spend_by_date)
    ]

    return {
        "labels": labels,
        "actual_sales": [None] * len(labels),
        "predicted_sales": predictions,
        "projected_ad_spend": projected_ad_spend,
    }


def ad_investment_summary(
    product_df: pd.DataFrame,
    baseline_forecast: dict,
    boosted_forecast: dict,
) -> dict:
    historical_sales = float(product_df["sales"].sum())
    historical_ad_spend = float(product_df["ad_spend"].sum())
    historical_gross_profit = historical_sales * ESTIMATED_PROFIT_PER_SALE
    historical_net_profit = historical_gross_profit - historical_ad_spend
    historical_profit_margin = (
        (historical_net_profit / historical_gross_profit) * 100
        if historical_gross_profit
        else 0
    )
    historical_sales_per_ad = (
        historical_sales / historical_ad_spend
        if historical_ad_spend
        else 0
    )

    forecast_sales = float(np.sum(baseline_forecast.get("predicted_sales", [])))
    forecast_ad_spend = float(np.sum(baseline_forecast.get("projected_ad_spend", [])))
    forecast_net_profit = (forecast_sales * ESTIMATED_PROFIT_PER_SALE) - forecast_ad_spend

    boosted_sales = float(np.sum(boosted_forecast.get("predicted_sales", [])))
    boosted_ad_spend = float(np.sum(boosted_forecast.get("projected_ad_spend", [])))
    boosted_net_profit = (boosted_sales * ESTIMATED_PROFIT_PER_SALE) - boosted_ad_spend

    additional_ad_spend = boosted_ad_spend - forecast_ad_spend
    incremental_sales = boosted_sales - forecast_sales
    incremental_profit = boosted_net_profit - forecast_net_profit
    incremental_roi = (
        (incremental_profit / additional_ad_spend) * 100
        if additional_ad_spend > 0
        else 0
    )

    if forecast_net_profit < 0 or historical_net_profit < 0:
        spend_risk_level = "Critical"
        spend_risk_action = "Do not spend"
        spend_risk_reason = "Projected or historical profit is negative after ad spend, so more budget is likely to destroy value."
    elif incremental_profit < 0 or incremental_roi < 0:
        spend_risk_level = "High"
        spend_risk_action = "Reduce ad spend"
        spend_risk_reason = "The uplift scenario does not produce enough incremental profit to justify additional advertising."
    elif incremental_roi < 15 or historical_profit_margin < 12:
        spend_risk_level = "Moderate"
        spend_risk_action = "Cap ad spend"
        spend_risk_reason = "Returns are positive but thin, so keep spend controlled until demand signals strengthen."
    else:
        spend_risk_level = "Low"
        spend_risk_action = "Eligible to scale"
        spend_risk_reason = "Profitability and incremental return are strong enough to support a larger ad push."

    if historical_net_profit < 0 or incremental_profit < 0:
        recommendation = "Reduce ad spend"
        recommendation_tone = "risk"
        reason = "Ad spend is not converting into enough estimated profit for this selection."
    elif incremental_roi >= 25 and historical_profit_margin >= 20:
        recommendation = "Increase ad spend"
        recommendation_tone = "good"
        reason = "The forecast suggests additional ads can add profitable sales."
    else:
        recommendation = "Keep ad spend steady"
        recommendation_tone = "neutral"
        reason = "The expected return is positive but not strong enough to justify a larger push."

    return {
        "estimated_profit_per_sale": ESTIMATED_PROFIT_PER_SALE,
        "uplift_scenario": round((AD_SPEND_UPLIFT_SCENARIO - 1) * 100, 2),
        "historical_ad_spend": round(historical_ad_spend, 2),
        "historical_net_profit": round(historical_net_profit, 2),
        "historical_profit_margin": round(historical_profit_margin, 2),
        "historical_sales_per_ad": round(historical_sales_per_ad, 2),
        "forecast_sales": round(forecast_sales, 2),
        "forecast_ad_spend": round(forecast_ad_spend, 2),
        "forecast_net_profit": round(forecast_net_profit, 2),
        "incremental_sales_if_more_ads": round(incremental_sales, 2),
        "incremental_profit_if_more_ads": round(incremental_profit, 2),
        "incremental_roi_percent": round(incremental_roi, 2),
        "spend_risk_level": spend_risk_level,
        "spend_risk_action": spend_risk_action,
        "spend_risk_reason": spend_risk_reason,
        "recommendation": recommendation,
        "recommendation_tone": recommendation_tone,
        "reason": reason,
    }


def model_quality_score(y_true: np.ndarray, predictions: np.ndarray) -> tuple[float, float, float, float]:
    mae = float(np.mean(np.abs(y_true - predictions)))
    rmse = float(np.sqrt(np.mean((y_true - predictions) ** 2)))
    mape = float(np.mean(np.abs((y_true - predictions) / y_true)) * 100)

    if len(y_true) > 1:
        correlation = float(np.corrcoef(y_true, predictions)[0, 1])
        if np.isnan(correlation):
            correlation = 0
        direction_accuracy = float(
            np.mean(np.sign(np.diff(y_true)) == np.sign(np.diff(predictions)))
        )
    else:
        correlation = 0
        direction_accuracy = 0

    shape_bonus = (max(correlation, 0) * 0.05) + (direction_accuracy * 0.03)
    score = mape - shape_bonus

    return score, mae, rmse, mape


def choose_local_model(
    X_train: pd.DataFrame,
    y_train: pd.Series,
    X_test: pd.DataFrame,
    y_test: np.ndarray,
) -> tuple[str, str, Optional[float], Optional[StandardScaler], object, np.ndarray, float, float, float]:
    best_result = None

    for alpha in RIDGE_ALPHA_OPTIONS:
        candidate_scaler = StandardScaler()
        X_train_scaled = candidate_scaler.fit_transform(X_train)
        X_test_scaled = candidate_scaler.transform(X_test)

        candidate_model = Ridge(alpha=alpha)
        candidate_model.fit(X_train_scaled, y_train)
        candidate_predictions = candidate_model.predict(X_test_scaled)
        score, mae, rmse, mape = model_quality_score(y_test, candidate_predictions)

        if best_result is None or score < best_result["score"]:
            best_result = {
                "score": score,
                "model_type": "Ridge Linear Regression",
                "model_key": "ridge",
                "alpha": alpha,
                "scaler": candidate_scaler,
                "model": candidate_model,
                "predictions": candidate_predictions,
                "mae": mae,
                "rmse": rmse,
                "mape": mape,
            }

    boosting_model = GradientBoostingRegressor(**GRADIENT_BOOSTING_CONFIG)
    boosting_model.fit(X_train, y_train)
    boosting_predictions = boosting_model.predict(X_test)
    score, mae, rmse, mape = model_quality_score(y_test, boosting_predictions)

    if best_result is None or score < best_result["score"]:
        best_result = {
            "score": score,
            "model_type": "Gradient Boosting Regressor",
            "model_key": "gradient_boosting",
            "alpha": None,
            "scaler": None,
            "model": boosting_model,
            "predictions": boosting_predictions,
            "mae": mae,
            "rmse": rmse,
            "mape": mape,
        }

    forest_model = RandomForestRegressor(**RANDOM_FOREST_CONFIG)
    forest_model.fit(X_train, y_train)
    forest_predictions = forest_model.predict(X_test)
    score, mae, rmse, mape = model_quality_score(y_test, forest_predictions)

    if best_result is None or score < best_result["score"]:
        best_result = {
            "score": score,
            "model_type": "Random Forest Regressor",
            "model_key": "random_forest",
            "alpha": None,
            "scaler": None,
            "model": forest_model,
            "predictions": forest_predictions,
            "mae": mae,
            "rmse": rmse,
            "mape": mape,
        }

    extra_trees_model = ExtraTreesRegressor(**EXTRA_TREES_CONFIG)
    extra_trees_model.fit(X_train, y_train)
    extra_trees_predictions = extra_trees_model.predict(X_test)
    score, mae, rmse, mape = model_quality_score(y_test, extra_trees_predictions)

    if best_result is None or score < best_result["score"]:
        best_result = {
            "score": score,
            "model_type": "Extra Trees Regressor",
            "model_key": "extra_trees",
            "alpha": None,
            "scaler": None,
            "model": extra_trees_model,
            "predictions": extra_trees_predictions,
            "mae": mae,
            "rmse": rmse,
            "mape": mape,
        }

    return (
        best_result["model_type"],
        best_result["model_key"],
        best_result["alpha"],
        best_result["scaler"],
        best_result["model"],
        best_result["predictions"],
        best_result["mae"],
        best_result["rmse"],
        best_result["mape"],
    )


def train_selected_model(
    model_key: str,
    selected_alpha: Optional[float],
    X: pd.DataFrame,
    y: pd.Series,
) -> tuple[object, Optional[StandardScaler]]:
    if model_key == "gradient_boosting":
        model = GradientBoostingRegressor(**GRADIENT_BOOSTING_CONFIG)
        model.fit(X, y)
        return model, None

    if model_key == "random_forest":
        model = RandomForestRegressor(**RANDOM_FOREST_CONFIG)
        model.fit(X, y)
        return model, None

    if model_key == "extra_trees":
        model = ExtraTreesRegressor(**EXTRA_TREES_CONFIG)
        model.fit(X, y)
        return model, None

    scaler = StandardScaler()
    X_scaled = scaler.fit_transform(X)
    model = Ridge(alpha=selected_alpha or 1.0)
    model.fit(X_scaled, y)
    return model, scaler


def build_walk_forward_test_predictions(
    featured_df: pd.DataFrame,
    split_index: int,
    model,
    scaler,
    feature_columns: list[str],
    encode_categorical_columns,
    calibration_offset: float,
) -> list[float]:
    working_history = featured_df.iloc[:split_index].copy().reset_index(drop=True)
    test_rows = featured_df.iloc[split_index:].copy().reset_index(drop=True)
    predictions: list[float] = []
    continuity_offset = None

    for horizon_index, row in test_rows.iterrows():
        forecast_date = pd.Timestamp(row["date"])
        feature_row = pd.DataFrame([row])
        encoded_row = encode_categorical_columns(feature_row)
        aligned_row = align_feature_columns(encoded_row, feature_columns)
        row_features = aligned_row[feature_columns]
        if scaler is not None:
            row_features = scaler.transform(row_features)

        raw_prediction = float(model.predict(row_features)[0]) + calibration_offset
        if continuity_offset is None:
            continuity_offset = float(working_history["sales"].iloc[-1]) - raw_prediction

        anchored_prediction = raw_prediction + (continuity_offset * max(0.35, 1 - (horizon_index * 0.08)))
        seasonal_sales = seasonal_projection(working_history, "sales", forecast_date, horizon_index)
        recent_mean = float(working_history["sales"].astype(float).tail(min(7, len(working_history))).mean())
        prediction = (0.35 * anchored_prediction) + (0.45 * seasonal_sales) + (0.20 * recent_mean)
        prediction = recent_sales_guardrail(working_history, prediction)
        predictions.append(round(float(prediction), 2))

        working_history = pd.concat(
            [working_history, pd.DataFrame([row])],
            ignore_index=True,
        )

    return predictions


def aggregate_chart_history(product_df: pd.DataFrame, product_name: str) -> pd.DataFrame:
    if product_df.empty or product_df["date"].is_unique:
        return product_df

    country_value = product_df["country"].iloc[0] if product_df["country"].nunique() == 1 else "All"
    industry_value = product_df["industry"].iloc[0] if product_df["industry"].nunique() == 1 else "All"

    aggregated = (
        product_df.groupby("date", as_index=False)
        .agg(
            search_interest=("search_interest", "mean"),
            social_mentions=("social_mentions", "sum"),
            website_visits=("website_visits", "sum"),
            ad_spend=("ad_spend", "sum"),
            sales=("sales", "sum"),
        )
        .sort_values("date")
        .reset_index(drop=True)
    )

    aggregated.insert(1, "country", country_value)
    aggregated.insert(2, "industry", industry_value)
    aggregated.insert(3, "product", product_name)
    return aggregated


def product_regression_chart(filtered: pd.DataFrame, product_name: str) -> dict:
    if not product_name:
        return {
            "product": "",
            "labels": [],
            "actual_sales": [],
            "predicted_sales": [],
            "trend_line": [],
            "formula": "",
            "message": "No product selected.",
        }

    product_df = filtered.sort_values("date").reset_index(drop=True)

    if product_df.empty:
        return {
            "product": product_name,
            "labels": [],
            "actual_sales": [],
            "predicted_sales": [],
            "trend_line": [],
            "formula": "",
            "message": "No data for selected filters.",
        }

    product_df = aggregate_chart_history(product_df, product_name)

    cache_key = (
        product_name,
        filtered["country"].iloc[0] if filtered["country"].nunique() == 1 else "All",
        filtered["industry"].iloc[0] if filtered["industry"].nunique() == 1 else "All",
        filtered["date"].min().strftime("%Y-%m-%d"),
        filtered["date"].max().strftime("%Y-%m-%d"),
        int(len(filtered)),
    )

    if cache_key in CHART_CACHE:
        return CHART_CACHE[cache_key]

    from train_model import create_features, encode_categorical_columns

    featured_df = create_features(product_df)

    if featured_df.empty:
        return {
            "product": product_name,
            "labels": [],
            "actual_sales": [],
            "predicted_sales": [],
            "trend_line": [],
            "formula": "",
            "message": "Not enough rows after feature engineering.",
        }

    encoded_df = encode_categorical_columns(featured_df).sort_values("date").reset_index(drop=True)
    feature_columns = [
        col for col in encoded_df.columns
        if col not in {"date", "sales"}
    ]

    split_index = max(int(len(encoded_df) * 0.8), 1)
    if split_index >= len(encoded_df):
        split_index = len(encoded_df) - 1

    train_df = encoded_df.iloc[:split_index].copy()
    test_df = encoded_df.iloc[split_index:].copy()

    X_train = train_df[feature_columns]
    y_train = train_df["sales"]

    X_all = encoded_df[feature_columns]
    y_all = encoded_df["sales"]

    X_test = test_df[feature_columns]
    y_test = y_all.iloc[split_index:].values
    (
        selected_model_type,
        selected_model_key,
        selected_alpha,
        _eval_scaler,
        _eval_model,
        test_predictions,
        local_mae,
        local_rmse,
        local_mape,
    ) = choose_local_model(X_train, y_train, X_test, y_test)

    calibration_window = min(7, len(test_predictions))
    calibration_offset = float(
        (y_test[-calibration_window:] - test_predictions[-calibration_window:]).mean()
    ) if calibration_window else 0

    forecast_model, forecast_scaler = train_selected_model(
        selected_model_key,
        selected_alpha,
        X_all,
        y_all,
    )

    if _eval_scaler is not None:
        historical_prediction_features = _eval_scaler.transform(X_all)
    else:
        historical_prediction_features = X_all

    model_historical_predictions = [
        round(float(value), 2)
        for value in _eval_model.predict(historical_prediction_features).tolist()
    ]
    future_forecast = build_future_forecast(
        product_df,
        forecast_model,
        forecast_scaler,
        feature_columns,
        create_features,
        encode_categorical_columns,
        calibration_offset,
    )
    boosted_future_forecast = build_future_forecast(
        product_df,
        forecast_model,
        forecast_scaler,
        feature_columns,
        create_features,
        encode_categorical_columns,
        calibration_offset,
        AD_SPEND_UPLIFT_SCENARIO,
    )
    ad_summary = ad_investment_summary(product_df, future_forecast, boosted_future_forecast)

    labels = [d.strftime("%Y-%m-%d") for d in encoded_df["date"]] + future_forecast["labels"]
    historical_actual_sales = actual_sales_values(encoded_df["sales"])
    actual_sales = historical_actual_sales + future_forecast["actual_sales"]
    predicted_sales = model_historical_predictions + future_forecast["predicted_sales"]
    confidence_lower, confidence_upper = build_forecast_confidence_range(
        actual_sales,
        predicted_sales,
        local_rmse,
        local_mape,
    )

    full_time_index = np.arange(len(labels)).reshape(-1, 1)
    prediction_values = np.array(predicted_sales, dtype=float)
    prediction_slope_model = LinearRegression()
    prediction_slope_model.fit(full_time_index, prediction_values)
    linear_trend_line = prediction_slope_model.predict(full_time_index)

    intercept = getattr(forecast_model, "intercept_", 0)
    coefficients = getattr(forecast_model, "coef_", [])

    formula_parts = [f"{round(float(intercept), 4)}"]

    hidden_features = {
        "search_interest",
        "website_visits",
        "ad_spend",
        "social_mentions",
    }

    for coef, feature in zip(coefficients, feature_columns):
        if feature in hidden_features:
            continue

        formula_parts.append(f"({round(float(coef), 4)} × {feature})")

    formula = "Predicted Sales = " + " + ".join(formula_parts)
    if selected_model_key == "gradient_boosting":
        formula = "Gradient boosting prediction using lag, seasonal, ad spend, and engagement features."

    chart = {
        "product": product_name,
        "labels": labels,
        "actual_sales": actual_sales,
        "predicted_sales": predicted_sales,
        "confidence_lower": confidence_lower,
        "confidence_upper": confidence_upper,
        "trend_line": predicted_sales,
        "linear_trend_line": [round(float(v), 2) for v in linear_trend_line.tolist()],
        "search_interest": [round(float(v), 2) for v in encoded_df["search_interest"].tolist()],
        "social_mentions": [round(float(v), 2) for v in encoded_df["social_mentions"].tolist()],
        "website_visits": [round(float(v), 2) for v in encoded_df["website_visits"].tolist()],
        "ad_spend": [round(float(v), 2) for v in encoded_df["ad_spend"].tolist()],
        "ad_investment": ad_summary,
        "formula": formula,
        "model_type": selected_model_type,
        "ridge_alpha": selected_alpha,
        "train_rows": int(len(train_df)),
        "test_rows": int(len(test_df)),
        "local_mae": round(local_mae, 4),
        "local_rmse": round(local_rmse, 4),
        "local_mape": round(local_mape, 4),
        "model_accuracy": round(100 - local_mape, 4),
        "trend_slope": round(float(prediction_slope_model.coef_[0]), 4),
        "trend_intercept": round(float(prediction_slope_model.intercept_), 4),
        "prediction_slope": round(float(prediction_slope_model.coef_[0]), 4),
        "prediction_intercept": round(float(prediction_slope_model.intercept_), 4),
    }
    CHART_CACHE[cache_key] = chart
    return chart


@app.route("/")
def home():
    return render_template("index.html")


@app.route("/api/auth/session", methods=["GET"])
def auth_session_endpoint():
    return jsonify({"account": public_account(refresh_session_account_from_db())})


@app.route("/api/auth/login", methods=["POST"])
def auth_login_endpoint():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))

    if not email or not password:
        return jsonify({"error": "Email and password are required."}), 400

    with db_connection() as conn:
        user = conn.execute(
            "SELECT name, email, password_hash, role FROM users WHERE lower(email) = ?",
            (email,),
        ).fetchone()

    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "No matching account found."}), 401

    account = {
        "name": user["name"],
        "email": user["email"],
        "role": user["role"],
    }
    session["account"] = account
    write_activity_log(
        "Logged in",
        "Authentication",
        f"{account['name']} signed in as {account['role']}.",
        account,
    )
    return jsonify({"account": account})


@app.route("/api/auth/signup", methods=["POST"])
def auth_signup_endpoint():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))

    if not name or not email or not password:
        return jsonify({"error": "Name, email, and password are required."}), 400

    if not is_valid_name(name):
        return jsonify({"error": NAME_RULE_MESSAGE}), 400

    role = inferred_signup_role(email, password)

    try:
        with db_connection() as conn:
            existing_user = conn.execute(
                "SELECT email, password_hash, role FROM users WHERE lower(email) = ?",
                (email,),
            ).fetchone()

            if existing_user:
                if not check_password_hash(existing_user["password_hash"], password):
                    return jsonify({"error": "An account with this email already exists."}), 409

                role = existing_user["role"]
                conn.execute(
                    """
                    UPDATE users
                    SET name = ?
                    WHERE lower(email) = ?
                    """,
                    (name, email),
                )
                account = {
                    "name": name,
                    "email": existing_user["email"],
                    "role": role,
                }
                session["account"] = account
                write_activity_log(
                    "Changed name",
                    "Settings",
                    f"{account['name']} updated the account name during sign up.",
                    account,
                    conn,
                )
                write_activity_log(
                    "Logged in",
                    "Authentication",
                    f"{account['name']} signed in as {account['role']}.",
                    account,
                    conn,
                )
                return jsonify({"account": account})

            if not is_strong_password(password):
                return jsonify({"error": PASSWORD_RULE_MESSAGE}), 400

            conn.execute(
                """
                INSERT INTO users (name, email, password_hash, role, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    name,
                    email,
                    generate_password_hash(password),
                    role,
                    datetime.now().isoformat(timespec="seconds"),
                ),
            )
    except sqlite3.IntegrityError:
        return jsonify({"error": "An account with this email already exists."}), 409

    account = {
        "name": name,
        "email": email,
        "role": role,
    }
    session["account"] = account
    write_activity_log(
        "Signed up",
        "Authentication",
        f"{account['name']} created a {account['role']} account.",
        account,
    )
    return jsonify({"account": account})


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout_endpoint():
    account = refresh_session_account_from_db()
    if not account.get("email"):
        data = request.get_json(silent=True) or {}
        snapshot = data.get("account") if isinstance(data.get("account"), dict) else {}
        if snapshot.get("email") and snapshot.get("role") in {"Admin", "Analyst"}:
            account = {
                "name": str(snapshot.get("name") or "Unknown user"),
                "email": str(snapshot.get("email") or ""),
                "role": str(snapshot.get("role") or "Viewer"),
            }

    if account.get("email"):
        write_activity_log(
            "Logged out",
            "Authentication",
            f"{account['name']} signed out from {account['role']} access.",
            account,
        )
    session.pop("account", None)
    return jsonify({"account": public_account(current_account())})


@app.route("/api/auth/update-profile", methods=["POST"])
def auth_update_profile_endpoint():
    account = current_account()
    if account["role"] == "Viewer" or not account.get("email"):
        return jsonify({"error": "Log in before updating your account."}), 401

    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()

    if not name:
        return jsonify({"error": "Name is required."}), 400

    if not is_valid_name(name):
        return jsonify({"error": NAME_RULE_MESSAGE}), 400

    with db_connection() as conn:
        conn.execute(
            """
            UPDATE users
            SET name = ?
            WHERE lower(email) = ?
            """,
            (name, account["email"].lower()),
        )
        if name != account.get("name"):
            write_activity_log(
                "Changed name",
                "Settings",
                f"{account['name']} changed account name to {name}.",
                {**account, "name": name},
                conn,
            )
        conn.commit()

    updated_account = {
        **account,
        "name": name,
    }
    session["account"] = updated_account
    return jsonify({"account": public_account(updated_account)})


@app.route("/api/auth/change-password", methods=["POST"])
def auth_change_password_endpoint():
    account = current_account()
    if account["role"] == "Viewer" or not account.get("email"):
        return jsonify({"error": "Log in before changing your password."}), 401

    data = request.get_json(silent=True) or {}
    current_password = str(data.get("current_password", ""))
    new_password = str(data.get("new_password", ""))

    if not current_password or not new_password:
        return jsonify({"error": "Current and new password are required."}), 400

    if not is_strong_password(new_password):
        return jsonify({"error": PASSWORD_RULE_MESSAGE}), 400

    with db_connection() as conn:
        user = conn.execute(
            "SELECT password_hash FROM users WHERE lower(email) = ?",
            (account["email"].lower(),),
        ).fetchone()

        if not user or not check_password_hash(user["password_hash"], current_password):
            return jsonify({"error": "Current password is not correct."}), 401

        conn.execute(
            """
            UPDATE users
            SET password_hash = ?
            WHERE lower(email) = ?
            """,
            (generate_password_hash(new_password), account["email"].lower()),
        )
        write_activity_log(
            "Changed password",
            "Settings",
            f"{account['name']} updated the account password.",
            account,
            conn,
        )
        conn.commit()

    return jsonify({"message": "Password updated."})


@app.route("/api/auth/delete-account", methods=["POST"])
def auth_delete_account_endpoint():
    account = current_account()
    if account["role"] == "Viewer" or not account.get("email"):
        return jsonify({"error": "Log in before deleting your account."}), 401

    data = request.get_json(silent=True) or {}
    password = str(data.get("password", ""))

    if not password:
        return jsonify({"error": "Password confirmation is required."}), 400

    with db_connection() as conn:
        user = conn.execute(
            "SELECT password_hash FROM users WHERE lower(email) = ?",
            (account["email"].lower(),),
        ).fetchone()

        if not user or not check_password_hash(user["password_hash"], password):
            return jsonify({"error": "Password confirmation is not correct."}), 401

        conn.execute(
            """
            INSERT INTO activity_log (time, user, role, action, section, details)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                datetime.now().isoformat(timespec="seconds"),
                account["name"],
                account["role"],
                "Deleted account",
                "Settings",
                f"{account['name']} deleted the account.",
            ),
        )
        conn.execute("DELETE FROM users WHERE lower(email) = ?", (account["email"].lower(),))
        conn.commit()

    session.pop("account", None)
    return jsonify({"account": public_account(current_account())})


def is_important_activity(action: str) -> bool:
    return action in IMPORTANT_ACTIVITY_ACTIONS or action.startswith("Exported ")


def repair_legacy_logout_row(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    item = dict(row)
    if (
        item.get("action") != "Logged out"
        or item.get("user") != "Guest viewer"
        or item.get("role") != "Viewer"
    ):
        return item

    match = re.search(r"\b(Admin|Analyst)\b", item.get("details", ""))
    legacy_role = match.group(1) if match else ""
    if not legacy_role:
        return item

    previous_login = conn.execute(
        """
        SELECT user, role
        FROM activity_log
        WHERE action = 'Logged in'
          AND role = ?
          AND time <= ?
        ORDER BY id DESC
        LIMIT 1
        """,
        (legacy_role, item["time"]),
    ).fetchone()

    if not previous_login:
        previous_login = conn.execute(
            """
            SELECT user, role
            FROM activity_log
            WHERE action = 'Logged in'
              AND role = ?
            ORDER BY ABS(strftime('%s', time) - strftime('%s', ?)) ASC, id DESC
            LIMIT 1
            """,
            (legacy_role, item["time"]),
        ).fetchone()

    if not previous_login and legacy_role == "Admin":
        item["user"] = ADMIN_DISPLAY_NAME
        item["role"] = "Admin"
        item["details"] = f"{ADMIN_DISPLAY_NAME} signed out from Admin access."
        return item

    if not previous_login:
        return item

    item["user"] = previous_login["user"]
    item["role"] = previous_login["role"]
    item["details"] = f"{item['user']} signed out from {item['role']} access."
    return item


def normalize_activity_row(item: dict) -> dict:
    if item.get("section") == "Security" and item.get("action") in {
        "Logged in",
        "Logged out",
        "Signed up",
    }:
        item["section"] = "Authentication"
    return item


def important_activity_rows(conn) -> list[dict]:
    action_placeholders = ", ".join("?" for _ in IMPORTANT_ACTIVITY_ACTIONS)
    rows = conn.execute(
        f"""
        SELECT time, user, role, action, section, details
        FROM activity_log
        WHERE action IN ({action_placeholders}) OR action LIKE 'Exported %'
        ORDER BY id DESC
        LIMIT 80
        """,
        IMPORTANT_ACTIVITY_ACTIONS,
    ).fetchall()
    return [normalize_activity_row(repair_legacy_logout_row(conn, row)) for row in rows]


@app.route("/api/activity-log", methods=["GET", "POST", "DELETE"])
def activity_log_endpoint():
    if request.method == "GET":
        with db_connection() as conn:
            items = important_activity_rows(conn)
        return jsonify({"items": items})

    account = current_account()

    if request.method == "DELETE":
        if account["role"] != "Admin":
            return jsonify({"error": "Only Admin can clear the activity log."}), 403
        with db_connection() as conn:
            conn.execute("DELETE FROM activity_log")
        return jsonify({"items": []})

    data = request.get_json(silent=True) or {}
    action = str(data.get("action", "")).strip()
    section = str(data.get("section", "")).strip()
    details = str(data.get("details", "")).strip()

    if not action or not section:
        return jsonify({"error": "Action and section are required."}), 400

    if not is_important_activity(action):
        with db_connection() as conn:
            items = important_activity_rows(conn)
        return jsonify({"items": items})

    with db_connection() as conn:
        write_activity_log(action, section, details, account, conn)
        items = important_activity_rows(conn)

    return jsonify({"items": items})


@app.route("/api/filter-options", methods=["GET"])
def filter_options_endpoint():
    try:
        df = load_dataset()
        return jsonify(get_filter_options(df))
    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/dashboard", methods=["GET"])
def dashboard_endpoint():
    try:
        df = load_dataset()

        country = request.args.get("country", "All")
        industry = request.args.get("industry", "All")
        product = request.args.get("product", "All")
        time_window = request.args.get("time_window", "last_30_days")

        filtered = apply_filters(df, country, industry, product, time_window)
        ranking_filtered = apply_filters(
            df,
            country=country,
            industry=industry,
            product=None,
            time_window=time_window,
        )
        overview = build_overview(filtered)
        budget_summary = build_budget_summary(filtered)
        optimization_engine = build_profit_optimization_engine(filtered, budget_summary)
        top_10 = top_products(ranking_filtered, limit=None)
        sales_breakdowns = build_sales_breakdowns(df, country, industry, product, time_window)
        country_map = build_country_map_metrics(df, country, industry, product, time_window)

        selected_product = product
        if selected_product == "All":
            selected_product = top_10[0]["product"] if top_10 else "All"

        chart_filtered = apply_filters(
            df,
            country=country,
            industry=industry,
            product=selected_product,
            time_window=time_window,
        )

        chart = product_regression_chart(chart_filtered, selected_product)

        return jsonify({
            "filters": {
                "country": country,
                "industry": industry,
                "product": product,
                "time_window": time_window,
            },
            "overview": overview,
            "budget_summary": budget_summary,
            "optimization_engine": optimization_engine,
            "top_products": top_10,
            "sales_breakdowns": sales_breakdowns,
            "country_map": country_map,
            "selected_product": selected_product,
            "chart": chart,
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/product-chart", methods=["GET"])
def product_chart_endpoint():
    try:
        df = load_dataset()

        country = request.args.get("country", "All")
        industry = request.args.get("industry", "All")
        product = request.args.get("product", "")
        time_window = request.args.get("time_window", "last_30_days")

        filtered = apply_filters(
            df,
            country=country,
            industry=industry,
            product=product,
            time_window=time_window,
        )

        chart = product_regression_chart(filtered, product)
        return jsonify(chart)

    except Exception as e:
        return jsonify({"error": str(e)}), 400


def pdf_text(value) -> str:
    return str(value).replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def top_products_pdf(export_df: pd.DataFrame, country: str, industry: str, time_window: str) -> bytes:
    rows = export_df.to_dict("records")
    row_lines = [
        f"{int(row.get('rank', 0)):>2}. {row.get('product', '-')[:24]:<24} "
        f"Sales: {float(row.get('total_sales', 0)):>10.2f}  "
        f"Avg: {float(row.get('average_sales', 0)):>8.2f}"
        for row in rows
    ] or ["No rows found for the selected filters."]
    header_lines = [
        "PulseData - Top Products Export",
        f"Country filter: {country}",
        f"Category filter: {industry}",
        f"Time filter: {time_window}",
        f"Rows: {len(rows)}",
        "",
        "Rank Product                    Total Sales     Average",
        "-------------------------------------------------------",
    ]
    lines = header_lines + row_lines
    pages = [lines[index:index + 42] for index in range(0, len(lines), 42)]
    objects: list[bytes] = []

    def add_object(body: bytes) -> int:
        objects.append(body)
        return len(objects)

    catalog_id = add_object(b"<< /Type /Catalog /Pages 2 0 R >>")
    pages_id = add_object(b"")
    font_id = add_object(b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>")
    page_ids = []

    for page_lines in pages:
        text_parts = ["BT", "/F1 10 Tf", "48 780 Td", "14 TL"]
        for line in page_lines:
            text_parts.append(f"({pdf_text(line)}) Tj")
            text_parts.append("T*")
        text_parts.append("ET")
        stream = "\n".join(text_parts).encode("latin-1", errors="replace")
        content_id = add_object(
            b"<< /Length " + str(len(stream)).encode("ascii") + b" >>\nstream\n"
            + stream
            + b"\nendstream"
        )
        page_id = add_object(
            f"<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 {font_id} 0 R >> >> /Contents {content_id} 0 R >>".encode("ascii")
        )
        page_ids.append(page_id)

    objects[pages_id - 1] = (
        f"<< /Type /Pages /Kids [{' '.join(f'{page_id} 0 R' for page_id in page_ids)}] "
        f"/Count {len(page_ids)} >>"
    ).encode("ascii")
    assert catalog_id == 1

    output = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for object_id, body in enumerate(objects, start=1):
        offsets.append(len(output))
        output.extend(f"{object_id} 0 obj\n".encode("ascii"))
        output.extend(body)
        output.extend(b"\nendobj\n")
    xref_offset = len(output)
    output.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    output.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        output.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    output.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_offset}\n%%EOF".encode("ascii")
    )
    return bytes(output)


@app.route("/api/export/top-products", methods=["GET"])
@app.route("/api/export/top-products.csv", methods=["GET"])
def export_top_products_endpoint():
    account = current_account()
    if account["role"] not in {"Admin", "Analyst"}:
        return jsonify({"error": "Log in as Analyst or Admin to export files."}), 403

    try:
        df = load_dataset()

        country = request.args.get("country", "All")
        industry = request.args.get("industry", "All")
        time_window = request.args.get("time_window", "last_30_days")
        export_format = request.args.get("format", "csv").lower()
        if request.path.endswith(".csv"):
            export_format = "csv"
        if export_format not in {"csv", "json", "pdf"}:
            return jsonify({"error": "Unsupported export format."}), 400

        filtered = apply_filters(
            df,
            country=country,
            industry=industry,
            product=None,
            time_window=time_window,
        )
        rows = top_products(filtered, limit=None)
        export_df = pd.DataFrame(rows)

        if export_df.empty:
            export_df = pd.DataFrame(columns=[
                "rank",
                "product",
                "total_sales",
                "avg_sales",
                "total_visits",
                "total_mentions",
                "total_search_interest",
            ])

        export_df = export_df.rename(columns={
            "industry": "category",
            "avg_sales": "average_sales",
            "total_mentions": "mentions",
            "total_search_interest": "search_interest",
        })
        export_df.insert(0, "country_filter", country)
        export_df.insert(1, "category_filter", industry)
        export_df.insert(2, "time_filter", time_window)
        export_df.insert(3, "exported_at", datetime.now().isoformat(timespec="seconds"))

        safe_country = country.lower().replace(" ", "-") if country != "All" else "all-countries"
        safe_category = industry.lower().replace(" ", "-") if industry != "All" else "all-categories"
        file_name = f"top-products-{safe_country}-{safe_category}.{export_format}"

        if export_format == "json":
            body = export_df.to_json(orient="records", indent=2)
            mimetype = "application/json"
        elif export_format == "pdf":
            body = top_products_pdf(export_df, country, industry, time_window)
            mimetype = "application/pdf"
        else:
            body = export_df.to_csv(index=False)
            mimetype = "text/csv"

        write_activity_log(
            f"Exported {export_format.upper()}",
            "Top Products",
            f"{account['name']} exported {len(export_df)} top-product rows for country={country}, category={industry}, time={time_window}.",
            account,
        )

        return Response(
            body,
            mimetype=mimetype,
            headers={
                "Content-Disposition": f"attachment; filename={file_name}",
                "Cache-Control": "no-store",
            },
        )

    except Exception as e:
        return jsonify({"error": str(e)}), 400


@app.route("/api/daily-sales-report", methods=["GET"])
def daily_sales_report_endpoint():
    try:
        df = load_dataset()

        country = request.args.get("country", "All")
        industry = request.args.get("industry", "All")
        product = request.args.get("product", "All")
        time_window = request.args.get("time_window", "last_30_days")

        filtered = apply_filters(
            df,
            country=country,
            industry=industry,
            product=product,
            time_window="all" if time_window == "last_30_days" else time_window,
        )

        report_period_label = "Selected period"
        report_note = "Sales by date for the current filters."
        if time_window == "last_30_days":
            filtered, report_period_label, report_note = filter_daily_report_month(filtered)

        return jsonify({
            "filters": {
                "country": country,
                "industry": industry,
                "product": product,
                "time_window": time_window,
            },
            "period_label": report_period_label,
            "period_note": report_note,
            "rows": build_daily_sales(filtered),
        })

    except Exception as e:
        return jsonify({"error": str(e)}), 400


if __name__ == "__main__":
    init_database()
    app.run(host="localhost", port=5000, debug=False, use_reloader=False)
