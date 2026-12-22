"""
Unit & integration tests for Feature 2: PostgreSQL Schema / Metadata Analyzer.
Tests metadata transformation, password sanitization, connection error handling, and API.
"""

import os
import sys
from types import ModuleType
from unittest.mock import MagicMock, patch
import pytest
from fastapi.testclient import TestClient

from dbscope.api.main import app
from dbscope.metadata.service import (
    PostgresMetadataService,
    mask_connection_url,
    normalize_schema_metadata,
)

client = TestClient(app)


class TestPostgresMetadataService:
    """Test suite for PostgresMetadataService normalization and safety."""

    def test_mask_connection_url_with_password(self):
        """Verify that password is completely masked in connection URLs."""
        url = "postgresql://myuser:supersecret_pass123@localhost:5432/production_db"
        masked = mask_connection_url(url)

        assert "supersecret_pass123" not in masked
        assert masked == "postgresql://myuser:****@localhost:5432/production_db"

    def test_mask_connection_url_without_password(self):
        """Verify that URLs without password remain intact."""
        url = "postgresql://localhost:5432/production_db"
        assert mask_connection_url(url) == url

    def test_mask_connection_url_empty(self):
        """Verify empty connection string handling."""
        assert mask_connection_url("") == ""

    def test_normalize_schema_metadata_single_table(self):
        """Test transformation of raw catalog rows into structured table schema."""
        raw_columns = [
            {
                "table_name": "users",
                "column_name": "id",
                "data_type": "integer",
                "is_nullable": "NO",
                "ordinal_position": 1,
            },
            {
                "table_name": "users",
                "column_name": "name",
                "data_type": "character varying",
                "is_nullable": "YES",
                "ordinal_position": 2,
            },
            {
                "table_name": "users",
                "column_name": "email",
                "data_type": "character varying",
                "is_nullable": "YES",
                "ordinal_position": 3,
            },
            {
                "table_name": "users",
                "column_name": "created_at",
                "data_type": "timestamp without time zone",
                "is_nullable": "NO",
                "ordinal_position": 4,
            },
        ]

        raw_pks = [
            {"table_name": "users", "column_name": "id"}
        ]

        result = normalize_schema_metadata(raw_columns, raw_pks)

        assert "tables" in result
        assert len(result["tables"]) == 1

        users_table = result["tables"][0]
        assert users_table["name"] == "users"
        assert len(users_table["columns"]) == 4

        # Check id column
        col_id = users_table["columns"][0]
        assert col_id["name"] == "id"
        assert col_id["data_type"] == "integer"
        assert col_id["is_nullable"] is False
        assert col_id["is_primary_key"] is True

        # Check name column
        col_name = users_table["columns"][1]
        assert col_name["name"] == "name"
        assert col_name["data_type"] == "character varying"
        assert col_name["is_nullable"] is True
        assert col_name["is_primary_key"] is False

        # Check email column
        col_email = users_table["columns"][2]
        assert col_email["name"] == "email"
        assert col_email["data_type"] == "character varying"
        assert col_email["is_nullable"] is True
        assert col_email["is_primary_key"] is False

    def test_normalize_schema_metadata_multiple_tables(self):
        """Test transformation across multiple tables preserving grouping."""
        raw_columns = [
            {
                "table_name": "users",
                "column_name": "id",
                "data_type": "integer",
                "is_nullable": "NO",
                "ordinal_position": 1,
            },
            {
                "table_name": "orders",
                "column_name": "order_id",
                "data_type": "uuid",
                "is_nullable": "NO",
                "ordinal_position": 1,
            },
            {
                "table_name": "orders",
                "column_name": "amount",
                "data_type": "numeric",
                "is_nullable": "YES",
                "ordinal_position": 2,
            },
        ]

        raw_pks = [
            {"table_name": "users", "column_name": "id"},
            {"table_name": "orders", "column_name": "order_id"},
        ]

        result = normalize_schema_metadata(raw_columns, raw_pks)

        assert len(result["tables"]) == 2
        assert result["tables"][0]["name"] == "users"
        assert result["tables"][1]["name"] == "orders"
        assert len(result["tables"][1]["columns"]) == 2
        assert result["tables"][1]["columns"][0]["is_primary_key"] is True
        assert result["tables"][0]["indexes"] == []
        assert result["tables"][1]["indexes"] == []

    def test_normalize_schema_metadata_multiple_indexes_single_table(self):
        """Test normalizing multiple indexes attached to a single table."""
        raw_columns = [
            {"table_name": "users", "column_name": "id", "data_type": "integer", "is_nullable": "NO", "ordinal_position": 1},
            {"table_name": "users", "column_name": "name", "data_type": "character varying", "is_nullable": "NO", "ordinal_position": 2},
            {"table_name": "users", "column_name": "email", "data_type": "character varying", "is_nullable": "NO", "ordinal_position": 3},
        ]
        raw_indexes = [
            {"table_name": "users", "index_name": "users_pkey", "index_def": "CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)"},
            {"table_name": "users", "index_name": "users_email_key", "index_def": "CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email)"},
            {"table_name": "users", "index_name": "idx_users_name", "index_def": "CREATE INDEX idx_users_name ON public.users USING btree (name)"},
        ]

        result = normalize_schema_metadata(raw_columns, index_rows=raw_indexes)

        assert len(result["tables"]) == 1
        indexes = result["tables"][0]["indexes"]
        assert len(indexes) == 3
        assert [idx["name"] for idx in indexes] == ["users_pkey", "users_email_key", "idx_users_name"]
        assert all(idx["table"] == "users" for idx in indexes)
        assert indexes[2]["definition"] == "CREATE INDEX idx_users_name ON public.users USING btree (name)"

    def test_normalize_schema_metadata_multiple_tables_and_unindexed_table(self):
        """Test table-to-index mapping across multiple tables including tables without indexes."""
        raw_columns = [
            {"table_name": "users", "column_name": "id", "data_type": "integer", "is_nullable": "NO", "ordinal_position": 1},
            {"table_name": "orders", "column_name": "id", "data_type": "integer", "is_nullable": "NO", "ordinal_position": 1},
            {"table_name": "orders", "column_name": "user_id", "data_type": "integer", "is_nullable": "YES", "ordinal_position": 2},
            {"table_name": "audit_logs", "column_name": "message", "data_type": "text", "is_nullable": "YES", "ordinal_position": 1},
        ]
        raw_indexes = [
            {"table_name": "users", "index_name": "users_pkey", "index_def": "CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)"},
            {"table_name": "orders", "index_name": "orders_pkey", "index_def": "CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)"},
            {"table_name": "orders", "index_name": "idx_orders_user_id", "index_def": "CREATE INDEX idx_orders_user_id ON public.orders USING btree (user_id)"},
            {"table_name": "unmatched_table", "index_name": "idx_orphan", "index_def": "CREATE INDEX idx_orphan ON public.unmatched_table USING btree (id)"},
        ]

        result = normalize_schema_metadata(raw_columns, index_rows=raw_indexes)
        by_table = {tbl["name"]: tbl for tbl in result["tables"]}

        assert [idx["name"] for idx in by_table["users"]["indexes"]] == ["users_pkey"]
        assert by_table["users"]["indexes"][0]["table"] == "users"

        assert [idx["name"] for idx in by_table["orders"]["indexes"]] == ["orders_pkey", "idx_orders_user_id"]
        assert all(idx["table"] == "orders" for idx in by_table["orders"]["indexes"])

        assert by_table["audit_logs"]["indexes"] == []

    def test_service_raises_on_empty_url(self):
        """Service raises ValueError if connection URL is empty."""
        service = PostgresMetadataService("")
        with pytest.raises(ValueError, match="not provided"):
            service.inspect_schema()

    def test_service_safely_reports_driver_or_connection_failure(self):
        """Service reports connection failure without leaking credentials."""
        secret_pass = "topsecret987"
        url = f"postgresql://admin:{secret_pass}@nonexistent-host.local:5432/mydb"
        service = PostgresMetadataService(url)

        with pytest.raises(RuntimeError) as exc_info:
            service.inspect_schema()

        error_message = str(exc_info.value)
        # Ensure raw password is NOT present
        assert secret_pass not in error_message
        # Ensure masked version is present
        assert "admin:****@nonexistent-host.local" in error_message

    def test_psycopg2_driver_path_supported(self):
        """Verify psycopg2 driver path for test_connection and inspect_schema."""
        mock_psycopg2 = ModuleType("psycopg2")
        mock_extras = ModuleType("psycopg2.extras")
        mock_extras.DictCursor = object()
        mock_psycopg2.extras = mock_extras

        mock_conn = MagicMock()
        mock_cur = MagicMock()
        mock_conn.cursor.return_value.__enter__.return_value = mock_cur
        mock_psycopg2.connect = MagicMock(return_value=mock_conn)

        # Sequence of fetchone/fetchall calls for test_connection then inspect_schema
        mock_cur.fetchone.return_value = ("PostgreSQL 16.0 on x86_64",)
        mock_cur.fetchall.side_effect = [
            [{"table_name": "users", "column_name": "id", "data_type": "integer", "is_nullable": "NO", "ordinal_position": 1}],
            [{"table_name": "users", "column_name": "id"}],
            [],
            [{"table_name": "users", "constraint_name": "users_pkey", "constraint_type": "PRIMARY KEY", "column_name": "id"}],
            [{"table_name": "users", "index_name": "users_pkey", "index_def": "CREATE UNIQUE INDEX users_pkey ON public.users (id)"}],
            [{"schema_name": "public"}],
        ]

        with patch.dict(sys.modules, {"psycopg2": mock_psycopg2, "psycopg2.extras": mock_extras}):
            service = PostgresMetadataService("postgresql://user:pass@localhost:5432/testdb")
            conn_res = service.test_connection()
            schema_res = service.inspect_schema("public")

        assert conn_res["success"] is True
        assert conn_res["database"] == "testdb"
        assert schema_res["total_tables"] == 1
        assert schema_res["tables"][0]["indexes"][0]["name"] == "users_pkey"


class TestMetadataAPI:
    """Test suite for /api/metadata/inspect endpoint."""

    def test_inspect_missing_url_returns_400(self):
        """Missing connection_url returns 400 Bad Request."""
        response = client.post("/api/metadata/inspect", json={})
        assert response.status_code == 400
        assert "connection url" in response.json()["detail"].lower()

    def test_inspect_unreachable_db_returns_503_and_masks_password(self):
        """Attempting inspection on unreachable host returns 503 and masks password."""
        secret_pass = "mypassword123"
        payload = {
            "connection_url": f"postgresql://appuser:{secret_pass}@127.0.0.1:59999/dummy",
            "schema_name": "public",
        }
        response = client.post("/api/metadata/inspect", json=payload)

        assert response.status_code == 503
        detail = response.json()["detail"]
        assert secret_pass not in detail
        assert "appuser:****@127.0.0.1" in detail


@pytest.mark.skipif(
    not os.environ.get("DBSCOPE_TEST_DATABASE_URL", "").strip(),
    reason="DBSCOPE_TEST_DATABASE_URL environment variable is not set; skipping live PostgreSQL integration test.",
)
class TestLivePostgresIndexExtraction:
    """Live integration tests against the running Docker PostgreSQL 16 test database."""

    def test_live_service_extracts_indexes_matching_pg_indexes(self):
        """Verify PostgresMetadataService extracts exact indexes from live dbscope_test database."""
        import psycopg
        import psycopg.rows

        live_db_url = os.environ["DBSCOPE_TEST_DATABASE_URL"].strip()

        with psycopg.connect(live_db_url, connect_timeout=3) as conn:
            with conn.cursor(row_factory=psycopg.rows.dict_row) as cur:
                cur.execute("SET TRANSACTION READ ONLY;")
                cur.execute(
                    "SELECT tablename, indexname, indexdef FROM pg_indexes "
                    "WHERE schemaname = 'public' ORDER BY tablename, indexname;"
                )
                expected_rows = cur.fetchall()

        expected_by_table = {}
        for row in expected_rows:
            expected_by_table.setdefault(row["tablename"], []).append(
                {
                    "name": row["indexname"],
                    "table": row["tablename"],
                    "definition": row["indexdef"],
                }
            )

        service = PostgresMetadataService(connection_url=live_db_url)
        result = service.inspect_schema(schema_name="public")

        assert "pg_toast" not in result["schemas"]
        assert "public" in result["schemas"]

        tables_by_name = {t["name"]: t for t in result["tables"]}
        assert "users" in tables_by_name
        assert "orders" in tables_by_name

        assert tables_by_name["users"]["indexes"] == expected_by_table["users"]
        assert tables_by_name["orders"]["indexes"] == expected_by_table["orders"]

        assert {i["name"] for i in tables_by_name["users"]["indexes"]} == {
            "users_pkey",
            "users_email_key",
            "idx_users_name",
        }
        assert {i["name"] for i in tables_by_name["orders"]["indexes"]} == {
            "orders_pkey",
            "idx_orders_user_id",
        }

    def test_live_api_inspect_returns_indexes(self):
        """Verify POST /api/metadata/inspect returns structured index metadata from live PostgreSQL."""
        live_db_url = os.environ["DBSCOPE_TEST_DATABASE_URL"].strip()
        payload = {
            "connection_url": live_db_url,
            "schema_name": "public",
        }
        response = client.post("/api/metadata/inspect", json=payload)

        assert response.status_code == 200
        data = response.json()
        assert "pg_toast" not in data["schemas"]

        tables_by_name = {t["name"]: t for t in data["tables"]}
        assert {i["name"] for i in tables_by_name["users"]["indexes"]} == {
            "users_pkey",
            "users_email_key",
            "idx_users_name",
        }
        assert {i["name"] for i in tables_by_name["orders"]["indexes"]} == {
            "orders_pkey",
            "idx_orders_user_id",
        }
        for tbl_name, tbl in tables_by_name.items():
            for idx in tbl["indexes"]:
                assert idx["table"] == tbl_name
                assert idx["definition"].upper().startswith("CREATE ")
