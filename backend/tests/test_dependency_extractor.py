"""
Unit & integration tests for Feature 3: Dependency Extraction Prototype.
Tests AST extraction of ORM models, Pydantic schemas, and FastAPI routes for changed database columns.
"""

import pytest
from fastapi.testclient import TestClient

from dbscope.api.main import app
from dbscope.dependencies.extractor import DependencyExtractor

client = TestClient(app)


class TestDependencyExtractor:
    """Test suite for DependencyExtractor service."""

    @pytest.fixture
    def extractor(self):
        """Provide a DependencyExtractor instance targeting the sample_app."""
        return DependencyExtractor()

    def test_extract_users_email_orm_model(self, extractor):
        """Verify that users.email detects SQLAlchemy User.email model attribute."""
        result = extractor.extract_dependencies("users.email")

        assert result["changed_object"] == "users.email"
        orm_deps = [d for d in result["dependencies"] if d["type"] == "orm_model"]

        assert len(orm_deps) == 1
        assert orm_deps[0]["name"] == "User.email"
        assert orm_deps[0]["file"] == "models.py"
        assert isinstance(orm_deps[0]["line"], int)

    def test_extract_users_email_pydantic_schema(self, extractor):
        """Verify that users.email detects Pydantic UserResponse.email schema field."""
        result = extractor.extract_dependencies("users.email")

        pydantic_deps = [d for d in result["dependencies"] if d["type"] == "pydantic_schema"]

        assert len(pydantic_deps) == 1
        assert pydantic_deps[0]["name"] == "UserResponse.email"
        assert pydantic_deps[0]["file"] == "schemas.py"
        assert isinstance(pydantic_deps[0]["line"], int)

    def test_extract_users_email_fastapi_route(self, extractor):
        """Verify that users.email traces through to GET /users/{id} route."""
        result = extractor.extract_dependencies("users.email")

        route_deps = [d for d in result["dependencies"] if d["type"] == "fastapi_route"]

        assert len(route_deps) == 1
        assert route_deps[0]["name"] == "GET /users/{id}"
        assert route_deps[0]["file"] == "routes.py"
        assert isinstance(route_deps[0]["line"], int)

    def test_extract_all_three_layers(self, extractor):
        """Verify the full 3-tier ripple effect: Model -> Schema -> Route."""
        result = extractor.extract_dependencies("users.email")
        dep_names = [d["name"] for d in result["dependencies"]]

        assert "User.email" in dep_names
        assert "UserResponse.email" in dep_names
        assert "GET /users/{id}" in dep_names

    def test_unknown_column_returns_empty_dependencies(self, extractor):
        """Querying a non-existent column returns an empty dependency list."""
        result = extractor.extract_dependencies("users.non_existent_col")

        assert result["changed_object"] == "users.non_existent_col"
        assert result["dependencies"] == []

    def test_unknown_table_returns_empty_dependencies(self, extractor):
        """Querying an unknown table returns an empty dependency list."""
        result = extractor.extract_dependencies("orders.tracking_code")

        assert result["changed_object"] == "orders.tracking_code"
        assert result["dependencies"] == []

    def test_empty_input_raises_value_error(self, extractor):
        """Empty or whitespace input raises ValueError."""
        with pytest.raises(ValueError, match="empty"):
            extractor.extract_dependencies("")

        with pytest.raises(ValueError, match="empty"):
            extractor.extract_dependencies("   ")

    def test_invalid_format_raises_value_error(self, extractor):
        """Input without dot separator raises descriptive ValueError."""
        with pytest.raises(ValueError, match="table.column"):
            extractor.extract_dependencies("users")

        with pytest.raises(ValueError, match="table.column"):
            extractor.extract_dependencies("users.")


class TestDependencyAPI:
    """Test suite for /api/dependencies/extract endpoint."""

    def test_extract_api_success(self):
        """Verify valid API call returns 200 and structured dependencies."""
        payload = {"changed_object": "users.email"}
        response = client.post("/api/dependencies/extract", json=payload)

        assert response.status_code == 200
        data = response.json()
        assert data["changed_object"] == "users.email"
        assert len(data["dependencies"]) == 3

        types = [d["type"] for d in data["dependencies"]]
        assert "orm_model" in types
        assert "pydantic_schema" in types
        assert "fastapi_route" in types

    def test_extract_api_unknown_column(self):
        """Verify API call for unreferenced column returns 200 with empty list."""
        payload = {"changed_object": "users.unknown_col"}
        response = client.post("/api/dependencies/extract", json=payload)

        assert response.status_code == 200
        data = response.json()
        assert data["dependencies"] == []

    def test_extract_api_invalid_format_returns_400(self):
        """Verify API call with invalid format returns 400 Bad Request."""
        payload = {"changed_object": "just_users"}
        response = client.post("/api/dependencies/extract", json=payload)

        assert response.status_code == 400
        assert "table.column" in response.json()["detail"].lower()

    def test_extract_api_empty_returns_400(self):
        """Verify API call with empty string returns 400 Bad Request."""
        payload = {"changed_object": ""}
        response = client.post("/api/dependencies/extract", json=payload)

        assert response.status_code == 400
        assert "empty" in response.json()["detail"].lower()


class TestImprovedDependencyExtraction:
    """Focused tests for async routes, SQLAlchemy queries, Core Tables, and schema-table mapping."""

    def test_async_fastapi_routes_and_annotations(self, tmp_path):
        """Detect async def FastAPI routes via response_model, subscripts, return/param types, and queries."""
        (tmp_path / "models.py").write_text(
            "from sqlalchemy import Column, Integer, String\n"
            "from sqlalchemy.orm import declarative_base\n"
            "Base = declarative_base()\n"
            "class User(Base):\n"
            "    __tablename__ = 'users'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    email = Column(String)\n",
            encoding="utf-8",
        )
        (tmp_path / "schemas.py").write_text(
            "from pydantic import BaseModel\n"
            "class UserOut(BaseModel):\n"
            "    email: str\n"
            "class CreateUserRequest(BaseModel):\n"
            "    email: str\n",
            encoding="utf-8",
        )
        (tmp_path / "routes.py").write_text(
            "from typing import List, Optional\n"
            "from fastapi import APIRouter\n"
            "from sqlalchemy import select\n"
            "from models import User\n"
            "from schemas import UserOut, CreateUserRequest\n"
            "router = APIRouter()\n\n"
            "@router.get('/users', response_model=List[UserOut])\n"
            "async def list_users():\n"
            "    return []\n\n"
            "@router.get('/users/by-return')\n"
            "async def get_user_return() -> Optional[UserOut]:\n"
            "    return None\n\n"
            "@router.post('/users')\n"
            "async def create_user(payload: CreateUserRequest):\n"
            "    return payload\n\n"
            "@router.api_route('/users/sync-check', methods=['PUT'])\n"
            "async def check_user_query(session):\n"
            "    return await session.execute(select(User).where(User.email == 'a@b.com'))\n",
            encoding="utf-8",
        )

        extractor = DependencyExtractor(source_dir=tmp_path)
        result = extractor.extract_dependencies("users.email")
        route_deps = [d for d in result["dependencies"] if d["type"] == "fastapi_route"]
        route_names = {d["name"] for d in route_deps}

        assert "GET /users" in route_names
        assert "GET /users/by-return" in route_names
        assert "POST /users" in route_names
        assert "PUT /users/sync-check" in route_names
        assert all("Async" in d["description"] for d in route_deps)

    def test_sqlalchemy_queries_orm_select_update_delete_text(self, tmp_path):
        """Detect session.query(), select(), update(), delete(), and raw text() SQL references."""
        (tmp_path / "models.py").write_text(
            "from sqlalchemy import Column, Integer, String\n"
            "from sqlalchemy.orm import declarative_base\n"
            "Base = declarative_base()\n"
            "class User(Base):\n"
            "    __tablename__ = 'users'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    email = Column(String)\n"
            "class Order(Base):\n"
            "    __tablename__ = 'orders'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    email = Column(String)\n",
            encoding="utf-8",
        )
        (tmp_path / "queries.py").write_text(
            "from sqlalchemy import select, update, delete, text\n"
            "from models import User, Order\n\n"
            "def find_user(session, email: str):\n"
            "    return session.query(User).filter(User.email == email).first()\n\n"
            "def find_user_filter_by(session, email: str):\n"
            "    return session.query(User).filter_by(email=email).all()\n\n"
            "def update_user_query(session, uid: int, new_email: str):\n"
            "    session.query(User).filter(User.id == uid).update({'email': new_email})\n\n"
            "async def fetch_email(session):\n"
            "    stmt = select(User).where(User.email.is_not(None))\n"
            "    return await session.scalars(stmt)\n\n"
            "def set_email(session, uid: int):\n"
            "    session.execute(update(User).where(User.id == uid).values(email='x@y.com'))\n\n"
            "def purge_email(session, email: str):\n"
            "    session.execute(delete(User).where(User.email == email))\n\n"
            "def raw_sql(session):\n"
            "    return session.execute(text('SELECT id, email FROM users WHERE email IS NOT NULL'))\n\n"
            "def unrelated_order_queries(session):\n"
            "    session.query(Order).filter(Order.email == 'o@x.com').first()\n"
            "    session.execute(text('SELECT id, email FROM orders'))\n",
            encoding="utf-8",
        )

        extractor = DependencyExtractor(source_dir=tmp_path)
        result = extractor.extract_dependencies("users.email")
        names = [d["name"] for d in result["dependencies"]]

        assert "User.email" in names
        assert "find_user:query(User.email)" in names
        assert "find_user_filter_by:query(User.email)" in names
        assert "update_user_query:query(User.email)" in names
        assert "fetch_email:select(User.email)" in names
        assert "set_email:update(User.email)" in names
        assert "purge_email:delete(User.email)" in names
        assert "raw_sql:text(users.email)" in names
        # Ensure queries targeting Order / orders do not false-positive on users.email
        assert not any("Order" in n or "unrelated_order_queries" in n for n in names)

    def test_sqlalchemy_core_table_definitions_and_references(self, tmp_path):
        """Detect Core Table(...) definitions, queries, standalone .c/.columns refs, and avoid multiline duplicates."""
        (tmp_path / "tables.py").write_text(
            "from sqlalchemy import MetaData, Table, Column, Integer, String\n"
            "metadata = MetaData()\n"
            "users_table = Table(\n"
            "    'users',\n"
            "    metadata,\n"
            "    Column('id', Integer, primary_key=True),\n"
            "    Column('email', String),\n"
            ")\n",
            encoding="utf-8",
        )
        (tmp_path / "core_queries.py").write_text(
            "from sqlalchemy import select, update, delete\n"
            "import tables\n"
            "from tables import users_table\n\n"
            "def core_select_multiline():\n"
            "    return (\n"
            "        select(users_table.c.id)\n"
            "        .where(users_table.c.email == 'a@b.com')\n"
            "    )\n\n"
            "def core_update_delete():\n"
            "    u = update(users_table).where(users_table.c.id == 1).values({users_table.c.email: 'b@c.com'})\n"
            "    d = delete(users_table).where(tables.users_table.columns.email == 'c@d.com')\n"
            "    return u, d\n\n"
            "def core_standalone_refs():\n"
            "    col_attr = users_table.c.email\n"
            "    col_sub = users_table.c['email']\n"
            "    return col_attr, col_sub\n",
            encoding="utf-8",
        )

        extractor = DependencyExtractor(source_dir=tmp_path)
        result = extractor.extract_dependencies("users.email")
        names = [d["name"] for d in result["dependencies"]]

        assert "users_table.email" in names
        assert "core_select_multiline:select(users_table.email)" in names
        # Multiline select should NOT emit an extra standalone users_table.c.email for the same .where()
        assert "core_select_multiline:users_table.c.email" not in names
        assert "core_update_delete:update(users_table.email)" in names
        assert "core_update_delete:delete(users_table.email)" in names
        assert names.count("core_standalone_refs:users_table.c.email") == 2

    def test_pydantic_schema_table_mapping_and_disambiguation(self, tmp_path):
        """Map Pydantic schemas accurately to target tables without cross-table false positives."""
        (tmp_path / "models.py").write_text(
            "from sqlalchemy import Column, Integer, String\n"
            "from sqlalchemy.orm import declarative_base\n"
            "Base = declarative_base()\n"
            "class User(Base):\n"
            "    __tablename__ = 'users'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    email = Column(String)\n"
            "class Order(Base):\n"
            "    __tablename__ = 'orders'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    status = Column(String)\n"
            "class OrderItem(Base):\n"
            "    __tablename__ = 'order_items'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    status = Column(String)\n"
            "class Company(Base):\n"
            "    __tablename__ = 'companies'\n"
            "    id = Column(Integer, primary_key=True)\n"
            "    email = Column(String)\n",
            encoding="utf-8",
        )
        (tmp_path / "schemas.py").write_text(
            "from pydantic import BaseModel\n"
            "class UserBase(BaseModel):\n"
            "    id: int\n"
            "class ProfileDTO(UserBase):\n"
            "    email: str\n"
            "class ExplicitUserPayload(BaseModel):\n"
            "    class Config:\n"
            "        orm_model = 'users'\n"
            "    email: str\n"
            "class CompanyResponse(BaseModel):\n"
            "    email: str\n"
            "class OrderResponse(BaseModel):\n"
            "    status: str\n"
            "class OrderItemResponse(BaseModel):\n"
            "    status: str\n",
            encoding="utf-8",
        )
        (tmp_path / "routes.py").write_text(
            "from fastapi import APIRouter\n"
            "from models import User\n"
            "from schemas import CompanyResponse\n"
            "router = APIRouter()\n"
            "@router.get('/users/{id}', response_model=CompanyResponse)\n"
            "async def get_user_with_wrong_name_schema(id: int):\n"
            "    return User()\n",
            encoding="utf-8",
        )

        extractor = DependencyExtractor(source_dir=tmp_path)

        # 1. users.email should match inherited ProfileDTO and explicit ExplicitUserPayload, NOT CompanyResponse
        users_res = extractor.extract_dependencies("users.email")
        user_schemas = {d["name"] for d in users_res["dependencies"] if d["type"] == "pydantic_schema"}
        assert "ProfileDTO.email" in user_schemas
        assert "ExplicitUserPayload.email" in user_schemas
        assert "CompanyResponse.email" not in user_schemas

        # 2. order_items.status should match OrderItemResponse, NOT OrderResponse
        item_res = extractor.extract_dependencies("order_items.status")
        item_schemas = {d["name"] for d in item_res["dependencies"] if d["type"] == "pydantic_schema"}
        assert item_schemas == {"OrderItemResponse.status"}

        # 3. orders.status should match OrderResponse, NOT OrderItemResponse
        order_res = extractor.extract_dependencies("orders.status")
        order_schemas = {d["name"] for d in order_res["dependencies"] if d["type"] == "pydantic_schema"}
        assert order_schemas == {"OrderResponse.status"}

        # 4. Non-existent column on users must NOT trigger route false positives via User model
        missing_col_res = extractor.extract_dependencies("users.non_existent_col")
        assert missing_col_res["dependencies"] == []
