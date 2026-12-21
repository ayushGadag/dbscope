"""
AST-based controlled dependency extractor for DBScope.
Traces database column changes through SQLAlchemy models, Pydantic schemas, and FastAPI routes.
Guarantees static, read-only analysis without executing source code.
"""

import ast
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from dbscope.dependencies.graph_builder import GraphBuilder
from dbscope.source.connector import collect_python_files, get_active_source_dir


def _get_call_name(node: ast.AST) -> str:
    """Helper to extract callable name from an AST Call or annotation node."""
    if isinstance(node, ast.Name):
        return node.id
    elif isinstance(node, ast.Attribute):
        return node.attr
    return ""


def _extract_type_names(node: Optional[ast.AST]) -> List[str]:
    """Recursively extract identifier/attribute names from annotations or subscripted types."""
    if node is None:
        return []
    names: List[str] = []
    if isinstance(node, ast.Name):
        names.append(node.id)
    elif isinstance(node, ast.Attribute):
        names.append(node.attr)
    elif isinstance(node, ast.Subscript):
        names.extend(_extract_type_names(node.value))
        names.extend(_extract_type_names(node.slice))
    elif isinstance(node, ast.Tuple):
        for elt in node.elts:
            names.extend(_extract_type_names(elt))
    elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        names.extend(_extract_type_names(node.left))
        names.extend(_extract_type_names(node.right))
    elif isinstance(node, ast.Call):
        names.extend(_extract_type_names(node.func))
        for arg in node.args:
            names.extend(_extract_type_names(arg))
    return names


def _extract_string_literal(node: ast.AST) -> Optional[str]:
    """Extract static string text from Constant, concatenated strings, or f-strings."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left = _extract_string_literal(node.left)
        right = _extract_string_literal(node.right)
        if left is not None and right is not None:
            return left + right
        return left or right
    if isinstance(node, ast.JoinedStr):
        parts = [v.value for v in node.values if isinstance(v, ast.Constant) and isinstance(v.value, str)]
        return " ".join(parts) if parts else None
    return None


def _singularize_token(token: str) -> str:
    """Return a simple singularized lowercase token for table/model matching."""
    t = token.lower()
    if t.endswith("ies") and len(t) > 3:
        return t[:-3] + "y"
    if t.endswith(("ses", "xes", "zes", "ches", "shes")) and len(t) > 3:
        return t[:-2]
    if t.endswith("s") and not t.endswith("ss") and len(t) > 1:
        return t[:-1]
    return t


def _split_tokens(identifier: str) -> Tuple[str, ...]:
    """Split snake_case or CamelCase identifier into normalized lowercase tokens."""
    if not identifier:
        return ()
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", identifier)
    raw_parts = [p.lower() for p in re.split(r"[^a-zA-Z0-9]+", spaced) if p]
    return tuple(raw_parts)


def _normalize_entity_variants(identifier: str) -> Set[Tuple[str, ...]]:
    """Build normalized token-tuple variants (raw and singularized) for an entity name."""
    tokens = _split_tokens(identifier)
    if not tokens:
        return set()
    # Strip generic Core table suffixes like _table / _tbl
    stripped = tokens[:-1] if len(tokens) > 1 and tokens[-1] in ("table", "tbl") else tokens
    variants: Set[Tuple[str, ...]] = set()
    for base in (tokens, stripped):
        variants.add(base)
        variants.add(tuple(_singularize_token(t) for t in base))
    return variants


def _best_entity_match_len(schema_tokens: Tuple[str, ...], entity_variants: Set[Tuple[str, ...]]) -> int:
    """Return longest contiguous token match length between schema_tokens and any entity variant."""
    if not schema_tokens:
        return 0
    singular_schema = tuple(_singularize_token(t) for t in schema_tokens)
    best = 0
    for variant in entity_variants:
        n = len(variant)
        if n == 0 or n > len(schema_tokens):
            continue
        for i in range(len(schema_tokens) - n + 1):
            if schema_tokens[i:i + n] == variant or singular_schema[i:i + n] == variant:
                best = max(best, n)
    return best


class DependencyExtractor:
    """
    Extracts application-level dependencies affected by database column changes.

    Analyzes:
    1. SQLAlchemy ORM models and SQLAlchemy Core Table definitions matching the altered table and column.
    2. Direct SQLAlchemy queries (`session.query()`, `select()`, `text()`) and Core column references.
    3. Pydantic schemas mapped to the target table and referencing the column name.
    4. Sync and async FastAPI route handlers consuming affected models, schemas, or queries.

    Safety:
    - Pure static AST parsing with Python's built-in `ast` module.
    - Never executes or imports the target source code.
    - Zero modifications to source files.
    """

    def __init__(
        self,
        sample_app_dir: Optional[Path] = None,
        source_dir: Optional[Path] = None,
    ):
        if source_dir is not None:
            self.source_dir = Path(source_dir)
        elif sample_app_dir is not None:
            self.source_dir = Path(sample_app_dir)
        else:
            self.source_dir = Path(__file__).resolve().parent.parent / "sample_app"

        # Retain self.sample_app_dir for full backwards compatibility
        self.sample_app_dir = self.source_dir

    def extract_dependencies(self, changed_object: str) -> Dict[str, Any]:
        """
        Extract code dependencies for a changed database column.

        Args:
            changed_object: A string formatted as 'table.column' (e.g. 'users.email').

        Returns:
            Structured dictionary listing all affected code components.
        """
        if not changed_object or not isinstance(changed_object, str):
            raise ValueError("changed_object cannot be empty.")

        cleaned = changed_object.strip()
        if not cleaned:
            raise ValueError("changed_object cannot be empty.")

        if "." not in cleaned:
            raise ValueError("changed_object must be in 'table.column' format (e.g., 'users.email').")

        parts = cleaned.split(".", 1)
        table_name = parts[0].strip()
        column_name = parts[1].strip()

        if not table_name or not column_name:
            raise ValueError("Both table and column must be specified in 'table.column' format, e.g. 'users.email'.")

        dependencies: List[Dict[str, Any]] = []
        parsed_files = self._load_parsed_files()

        # Step 1: Scan SQLAlchemy ORM models and Core Table definitions
        affected_models, table_models, other_models, other_tables = self._scan_orm_models(
            table_name, column_name, dependencies, parsed_files
        )
        core_tables, other_core_tables, core_other_tables = self._scan_core_tables(
            table_name, column_name, dependencies, parsed_files
        )
        other_tables.update(core_other_tables)

        # Include ORM models mapped to table_name even if column is accessed dynamically
        all_target_models = affected_models.union(table_models)

        # Step 2: Scan direct SQLAlchemy queries (session.query, select, update, delete, text) & Core column refs
        query_affected_funcs, query_dep_lines = self._scan_sqlalchemy_queries(
            table_name=table_name,
            column_name=column_name,
            target_models=all_target_models,
            other_models=other_models,
            core_tables=core_tables,
            other_core_tables=other_core_tables,
            dependencies=dependencies,
            parsed_files=parsed_files,
        )

        # Step 3: Scan Pydantic schemas with improved table-to-schema mapping
        affected_schemas = self._scan_pydantic_schemas(
            table_name=table_name,
            column_name=column_name,
            target_models=all_target_models,
            core_tables=core_tables,
            other_models=other_models,
            other_core_tables=other_core_tables,
            other_tables=other_tables,
            query_affected_funcs=query_affected_funcs,
            dependencies=dependencies,
            parsed_files=parsed_files,
        )

        # Step 4: Scan sync and async FastAPI route handlers
        self._scan_fastapi_routes(
            table_name=table_name,
            column_name=column_name,
            affected_schemas=affected_schemas,
            affected_models=affected_models,
            core_tables=core_tables,
            query_affected_funcs=query_affected_funcs,
            query_dep_lines=query_dep_lines,
            dependencies=dependencies,
            parsed_files=parsed_files,
        )

        return {
            "changed_object": f"{table_name}.{column_name}",
            "dependencies": dependencies,
        }

    def _format_path(self, path: Path) -> str:
        """Format path relative to source directory for clean reporting."""
        if path.parent == self.source_dir:
            return path.name
        try:
            return str(path.relative_to(self.source_dir)).replace("\\", "/")
        except ValueError:
            return path.name

    def _get_target_files(self, preferred_name: str, parsed_files: Optional[List[Tuple[Path, ast.Module]]] = None) -> List[Path]:
        """Return preferred file if it exists, along with all scanned Python files."""
        if parsed_files is not None:
            all_py = [p for p, _ in parsed_files]
        else:
            all_py = collect_python_files(self.source_dir)
        preferred = self.source_dir / preferred_name
        files: List[Path] = []
        if preferred.exists() and preferred in all_py:
            files.append(preferred)
        for f in all_py:
            if f not in files:
                files.append(f)
        return files

    def _load_parsed_files(self) -> List[Tuple[Path, ast.Module]]:
        """Parse all Python source files in source_dir once using ast.parse."""
        parsed: List[Tuple[Path, ast.Module]] = []
        for fpath in collect_python_files(self.source_dir):
            try:
                content = fpath.read_text(encoding="utf-8", errors="ignore")
                tree = ast.parse(content, filename=str(fpath))
                parsed.append((fpath, tree))
            except Exception:
                continue
        return parsed

    def _ordered_parsed_files(
        self,
        preferred_name: str,
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> List[Tuple[Path, ast.Module]]:
        """Order parsed files with preferred_name first for deterministic reporting."""
        preferred = self.source_dir / preferred_name
        by_path = {p: tree for p, tree in parsed_files}
        ordered: List[Tuple[Path, ast.Module]] = []
        if preferred in by_path:
            ordered.append((preferred, by_path[preferred]))
        for p, tree in parsed_files:
            if p != preferred:
                ordered.append((p, tree))
        return ordered

    def _is_orm_class(self, node: ast.ClassDef) -> bool:
        """Check if an AST ClassDef is an ORM model."""
        for item in node.body:
            if isinstance(item, ast.Assign):
                for t in item.targets:
                    if isinstance(t, ast.Name) and t.id == "__tablename__":
                        return True
        for base in node.bases:
            bname = _get_call_name(base)
            if bname in ("Base", "DeclarativeBase") and bname != "BaseModel":
                return True
        return False

    def _is_pydantic_class(self, node: ast.ClassDef, fpath: Path) -> bool:
        """Check if an AST ClassDef is a Pydantic schema."""
        for base in node.bases:
            bname = _get_call_name(base)
            if bname in ("BaseModel", "Schema") or "BaseModel" in bname:
                return True
        if "schema" in fpath.name.lower():
            # In a schema file, ensure it's not an ORM model
            return not self._is_orm_class(node)
        return False

    def _scan_orm_models(
        self,
        table_name: str,
        column_name: str,
        dependencies: List[Dict[str, Any]],
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> Tuple[Set[str], Set[str], Set[str], Set[str]]:
        """
        Scan Python source files for SQLAlchemy ORM classes matching table_name and column_name.
        Returns (affected_models, all_table_models, other_models, other_tables).
        """
        affected_models: Set[str] = set()
        table_models: Set[str] = set()
        other_models: Set[str] = set()
        other_tables: Set[str] = set()

        for fpath, tree in self._ordered_parsed_files("models.py", parsed_files):
            for node in tree.body:
                if isinstance(node, ast.ClassDef) and self._is_orm_class(node):
                    class_table: Optional[str] = None
                    for item in node.body:
                        if isinstance(item, ast.Assign):
                            for target in item.targets:
                                if isinstance(target, ast.Name) and target.id == "__tablename__":
                                    if isinstance(item.value, ast.Constant) and isinstance(item.value.value, str):
                                        class_table = item.value.value

                    table_matches = class_table == table_name
                    if not table_matches and class_table is None:
                        table_matches = bool(
                            _normalize_entity_variants(node.name).intersection(
                                _normalize_entity_variants(table_name)
                            )
                        )

                    if not table_matches:
                        other_models.add(node.name)
                        if class_table:
                            other_tables.add(class_table)
                        continue

                    table_models.add(node.name)
                    for item in node.body:
                        col_matched = False
                        lineno = item.lineno

                        if isinstance(item, ast.Assign):
                            for target in item.targets:
                                if isinstance(target, ast.Name) and target.id == column_name:
                                    if isinstance(item.value, ast.Call):
                                        call_func = _get_call_name(item.value.func)
                                        if call_func in ("Column", "mapped_column"):
                                            col_matched = True
                                    else:
                                        col_matched = True

                        elif isinstance(item, ast.AnnAssign):
                            if isinstance(item.target, ast.Name) and item.target.id == column_name:
                                col_matched = True

                        if col_matched:
                            affected_models.add(node.name)
                            dependencies.append(
                                {
                                    "name": f"{node.name}.{column_name}",
                                    "type": "orm_model",
                                    "file": self._format_path(fpath),
                                    "line": lineno,
                                    "relationship": f"Maps to {table_name}.{column_name} column",
                                    "description": f"SQLAlchemy Column attribute defined on class {node.name}",
                                }
                            )

        return affected_models, table_models, other_models, other_tables

    def _extract_table_call_info(self, call_node: ast.Call) -> Optional[str]:
        """Return table name if call_node is SQLAlchemy Core Table('name', ...)."""
        if _get_call_name(call_node.func) != "Table":
            return None
        if call_node.args and isinstance(call_node.args[0], ast.Constant) and isinstance(call_node.args[0].value, str):
            return call_node.args[0].value
        for kw in call_node.keywords:
            if kw.arg == "name" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                return kw.value.value
        return None

    def _extract_core_column_name(self, call_node: ast.Call) -> Optional[str]:
        """Return column name if call_node is Column('name', ...)."""
        if _get_call_name(call_node.func) != "Column":
            return None
        if call_node.args and isinstance(call_node.args[0], ast.Constant) and isinstance(call_node.args[0].value, str):
            return call_node.args[0].value
        for kw in call_node.keywords:
            if kw.arg == "name" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                return kw.value.value
        return None

    def _scan_core_tables(
        self,
        table_name: str,
        column_name: str,
        dependencies: List[Dict[str, Any]],
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> Tuple[Set[str], Set[str], Set[str]]:
        """
        Scan Python source files for SQLAlchemy Core Table(...) definitions.
        Returns (core_tables, other_core_tables, other_tables).
        """
        core_tables: Set[str] = set()
        other_core_tables: Set[str] = set()
        other_tables: Set[str] = set()

        for fpath, tree in self._ordered_parsed_files("models.py", parsed_files):
            for node in ast.walk(tree):
                var_name: Optional[str] = None
                call_node: Optional[ast.Call] = None

                if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
                    if len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                        var_name = node.targets[0].id
                        call_node = node.value
                elif isinstance(node, ast.AnnAssign) and isinstance(node.value, ast.Call):
                    if isinstance(node.target, ast.Name):
                        var_name = node.target.id
                        call_node = node.value

                if not var_name or not call_node:
                    continue

                tbl_name = self._extract_table_call_info(call_node)
                if not tbl_name:
                    continue

                if tbl_name != table_name:
                    other_core_tables.add(var_name)
                    other_tables.add(tbl_name)
                    continue

                core_tables.add(var_name)
                for arg in call_node.args:
                    if isinstance(arg, ast.Call):
                        col_arg = self._extract_core_column_name(arg)
                        if col_arg == column_name:
                            dependencies.append(
                                {
                                    "name": f"{var_name}.{column_name}",
                                    "type": "orm_model",
                                    "file": self._format_path(fpath),
                                    "line": arg.lineno,
                                    "relationship": f"SQLAlchemy Core Table maps to {table_name}.{column_name} column",
                                    "description": f"SQLAlchemy Core Column '{column_name}' defined on Table '{var_name}'",
                                }
                            )

        return core_tables, other_core_tables, other_tables

    def _is_target_entity_name(
        self,
        ident: str,
        table_name: str,
        target_models: Set[str],
        other_models: Set[str],
        core_tables: Set[str],
        other_core_tables: Set[str],
    ) -> bool:
        """Check whether an identifier refers to the target table/model/Core Table."""
        if ident in target_models or ident in core_tables:
            return True
        if ident in other_models or ident in other_core_tables:
            return False
        # Fallback convention when model/table definition resides outside scanned files
        ident_variants = _normalize_entity_variants(ident)
        table_variants = _normalize_entity_variants(table_name)
        return bool(ident_variants.intersection(table_variants))

    def _find_column_ref_target(
        self,
        node: ast.AST,
        table_name: str,
        column_name: str,
        target_models: Set[str],
        other_models: Set[str],
        core_tables: Set[str],
        other_core_tables: Set[str],
    ) -> Optional[str]:
        """
        Check if an AST node references `<Model>.<column>`, `models.<Model>.<column>`,
        `<core_table>.c.<column>`, `<core_table>.columns.<column>`, or `<core_table>.c['<column>']`.
        Returns the entity name if matched, else None.
        """
        if isinstance(node, ast.Attribute) and node.attr == column_name:
            # Pattern 1: Core table .c.<col> or .columns.<col> (direct or module-qualified)
            if isinstance(node.value, ast.Attribute) and node.value.attr in ("c", "columns"):
                tbl_owner = node.value.value
                if isinstance(tbl_owner, ast.Name):
                    tbl_var = tbl_owner.id
                    if self._is_target_entity_name(
                        tbl_var, table_name, target_models, other_models, core_tables, other_core_tables
                    ):
                        return tbl_var
                elif isinstance(tbl_owner, ast.Attribute):
                    tbl_var = tbl_owner.attr
                    if self._is_target_entity_name(
                        tbl_var, table_name, target_models, other_models, core_tables, other_core_tables
                    ):
                        return tbl_var
            # Pattern 2: Model.<col>
            elif isinstance(node.value, ast.Name):
                model_var = node.value.id
                if self._is_target_entity_name(
                    model_var, table_name, target_models, other_models, core_tables, other_core_tables
                ):
                    return model_var
            # Pattern 2b: module.Model.<col> (only when Model is an explicitly known target entity)
            elif isinstance(node.value, ast.Attribute) and node.value.attr not in ("c", "columns"):
                model_var = node.value.attr
                if model_var in target_models or model_var in core_tables:
                    return model_var

        elif isinstance(node, ast.Subscript):
            # Pattern 3: core_table.c['<col>'] or core_table.columns['<col>']
            if isinstance(node.value, ast.Attribute) and node.value.attr in ("c", "columns"):
                slice_val = node.slice.value if isinstance(node.slice, ast.Constant) else None
                if slice_val == column_name:
                    tbl_owner = node.value.value
                    tbl_var: Optional[str] = None
                    if isinstance(tbl_owner, ast.Name):
                        tbl_var = tbl_owner.id
                    elif isinstance(tbl_owner, ast.Attribute):
                        tbl_var = tbl_owner.attr
                    if tbl_var and self._is_target_entity_name(
                        tbl_var, table_name, target_models, other_models, core_tables, other_core_tables
                    ):
                        return tbl_var

        return None

    def _unwrap_call_chain(self, call_node: ast.Call) -> List[ast.Call]:
        """Return ordered list of chained calls from root call to outermost call."""
        chain: List[ast.Call] = []
        current: ast.AST = call_node
        while isinstance(current, ast.Call):
            chain.append(current)
            if isinstance(current.func, ast.Attribute) and isinstance(current.func.value, ast.Call):
                current = current.func.value
            else:
                break
        chain.reverse()
        return chain

    def _inspect_query_chain(
        self,
        chain: List[ast.Call],
        table_name: str,
        column_name: str,
        target_models: Set[str],
        other_models: Set[str],
        core_tables: Set[str],
        other_core_tables: Set[str],
    ) -> Optional[Tuple[str, str]]:
        """
        Inspect a SQLAlchemy query chain (`session.query(...)...` or `select(...)...`).
        Returns `(query_kind, target_label)` if it references the target table.column.
        """
        root = chain[0]
        root_name = _get_call_name(root.func)
        if root_name not in ("query", "select", "update", "delete", "insert"):
            return None

        # Determine if root targets our table/model
        root_target: Optional[str] = None
        for arg in root.args:
            direct_ref = self._find_column_ref_target(
                arg, table_name, column_name, target_models, other_models, core_tables, other_core_tables
            )
            if direct_ref:
                return (root_name, direct_ref)
            if isinstance(arg, ast.Name) and self._is_target_entity_name(
                arg.id, table_name, target_models, other_models, core_tables, other_core_tables
            ):
                root_target = arg.id
            elif isinstance(arg, ast.Attribute) and arg.attr not in ("c", "columns"):
                # Handle both User.other_col and module.User
                if isinstance(arg.value, ast.Name) and self._is_target_entity_name(
                    arg.value.id, table_name, target_models, other_models, core_tables, other_core_tables
                ):
                    root_target = arg.value.id
                elif arg.attr in target_models or arg.attr in core_tables:
                    root_target = arg.attr

        # Inspect every call in the chain for column references
        for call in chain:
            method_name = _get_call_name(call.func)
            for arg in call.args:
                if root_target and method_name in ("update", "values") and isinstance(arg, ast.Dict):
                    for key_node in arg.keys:
                        if isinstance(key_node, ast.Constant) and key_node.value == column_name:
                            return (root_name, root_target)
                for sub in ast.walk(arg):
                    matched = self._find_column_ref_target(
                        sub, table_name, column_name, target_models, other_models, core_tables, other_core_tables
                    )
                    if matched:
                        return (root_name, matched)

            for kw in call.keywords:
                if root_target and method_name in ("filter_by", "values") and kw.arg == column_name:
                    return (root_name, root_target)
                for sub in ast.walk(kw.value):
                    matched = self._find_column_ref_target(
                        sub, table_name, column_name, target_models, other_models, core_tables, other_core_tables
                    )
                    if matched:
                        return (root_name, matched)

        return None

    def _scan_sqlalchemy_queries(
        self,
        table_name: str,
        column_name: str,
        target_models: Set[str],
        other_models: Set[str],
        core_tables: Set[str],
        other_core_tables: Set[str],
        dependencies: List[Dict[str, Any]],
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> Tuple[Set[Tuple[Path, int]], Dict[Path, List[int]]]:
        """
        Scan Python source files for direct SQLAlchemy queries (`session.query()`, `select()`, `update()`, `delete()`, `text()`)
        and Core Table column references (`core_table.c.column`).
        Returns (affected_funcs, query_dep_lines_by_file).
        """
        affected_funcs: Set[Tuple[Path, int]] = set()
        query_dep_lines: Dict[Path, List[int]] = {}
        table_re = re.compile(rf"\b{re.escape(table_name)}\b", re.IGNORECASE)
        col_re = re.compile(rf"\b{re.escape(column_name)}\b", re.IGNORECASE)

        for fpath, tree in parsed_files:
            rel_path = self._format_path(fpath)
            seen_query_keys: Set[Tuple[str, int]] = set()

            def _record_line(lineno: int) -> None:
                query_dep_lines.setdefault(fpath, []).append(lineno)

            def _scan_node_scope(scope_node: ast.AST, func_name: Optional[str], func_lineno: Optional[int]) -> None:
                # 1. Identify outermost Call nodes (to avoid double-reporting inner calls in a chain)
                inner_chain_calls: Set[int] = set()
                all_calls: List[ast.Call] = []
                for sub in ast.walk(scope_node):
                    if isinstance(sub, ast.Call):
                        all_calls.append(sub)
                        if isinstance(sub.func, ast.Attribute) and isinstance(sub.func.value, ast.Call):
                            inner_chain_calls.add(id(sub.func.value))

                reported_node_ids: Set[int] = set()

                for call in all_calls:
                    # Check SQLAlchemy text("...") anywhere (even inside session.execute(text(...)))
                    if _get_call_name(call.func) == "text":
                        text_arg: Optional[ast.AST] = call.args[0] if call.args else None
                        if text_arg is None:
                            for kw in call.keywords:
                                if kw.arg == "text":
                                    text_arg = kw.value
                                    break
                        sql_text = _extract_string_literal(text_arg) if text_arg is not None else None
                        if sql_text and table_re.search(sql_text) and col_re.search(sql_text):
                            dep_name = (
                                f"{func_name}:text({table_name}.{column_name})"
                                if func_name
                                else f"text({table_name}.{column_name})"
                            )
                            key = (dep_name, call.lineno)
                            if key not in seen_query_keys:
                                seen_query_keys.add(key)
                                reported_node_ids.update(id(n) for n in ast.walk(call))
                                _record_line(call.lineno)
                                if func_lineno is not None:
                                    affected_funcs.add((fpath, func_lineno))
                                dependencies.append(
                                    {
                                        "name": dep_name,
                                        "type": "orm_model",
                                        "file": rel_path,
                                        "line": call.lineno,
                                        "relationship": f"References {table_name}.{column_name} in text() SQL",
                                        "description": f"Raw SQLAlchemy text() query referencing {table_name}.{column_name}",
                                    }
                                )
                        continue

                    if id(call) in inner_chain_calls:
                        continue

                    chain = self._unwrap_call_chain(call)
                    matched_query = self._inspect_query_chain(
                        chain=chain,
                        table_name=table_name,
                        column_name=column_name,
                        target_models=target_models,
                        other_models=other_models,
                        core_tables=core_tables,
                        other_core_tables=other_core_tables,
                    )
                    if matched_query:
                        q_kind, q_target = matched_query
                        base_label = f"{q_kind}({q_target}.{column_name})"
                        dep_name = f"{func_name}:{base_label}" if func_name else base_label
                        key = (dep_name, chain[0].lineno)
                        if key not in seen_query_keys:
                            seen_query_keys.add(key)
                            for c in chain:
                                reported_node_ids.update(id(n) for n in ast.walk(c))
                            _record_line(chain[0].lineno)
                            if func_lineno is not None:
                                affected_funcs.add((fpath, func_lineno))
                            dependencies.append(
                                {
                                    "name": dep_name,
                                    "type": "orm_model",
                                    "file": rel_path,
                                    "line": chain[0].lineno,
                                    "relationship": f"Queries {table_name}.{column_name} via {q_kind}()",
                                    "description": f"Direct SQLAlchemy {q_kind}() reference to {q_target}.{column_name}",
                                }
                            )

                # 2. Check standalone Core Table column references (e.g. users_table.c.email outside select/query)
                for sub in ast.walk(scope_node):
                    if id(sub) in reported_node_ids:
                        continue
                    is_core_attr = (
                        isinstance(sub, ast.Attribute)
                        and isinstance(sub.value, ast.Attribute)
                        and sub.value.attr in ("c", "columns")
                    )
                    if not (is_core_attr or isinstance(sub, ast.Subscript)):
                        continue
                    matched_tbl = self._find_column_ref_target(
                        sub, table_name, column_name, target_models, other_models, core_tables, other_core_tables
                    )
                    if matched_tbl:
                        dep_name = (
                            f"{func_name}:{matched_tbl}.c.{column_name}"
                            if func_name
                            else f"{matched_tbl}.c.{column_name}"
                        )
                        key = (dep_name, sub.lineno)
                        if key not in seen_query_keys:
                            seen_query_keys.add(key)
                            _record_line(sub.lineno)
                            if func_lineno is not None:
                                affected_funcs.add((fpath, func_lineno))
                            dependencies.append(
                                {
                                    "name": dep_name,
                                    "type": "orm_model",
                                    "file": rel_path,
                                    "line": sub.lineno,
                                    "relationship": f"References Core Table column {table_name}.{column_name}",
                                    "description": f"SQLAlchemy Core column reference {matched_tbl}.c.{column_name}",
                                }
                            )

            # Scan each function (sync & async) independently, plus module-level statements
            module_top_nodes: List[ast.stmt] = []
            for stmt in tree.body:
                if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    _scan_node_scope(stmt, stmt.name, stmt.lineno)
                elif isinstance(stmt, ast.ClassDef):
                    for item in stmt.body:
                        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                            _scan_node_scope(item, f"{stmt.name}.{item.name}", item.lineno)
                else:
                    module_top_nodes.append(stmt)

            if module_top_nodes:
                module_wrapper = ast.Module(body=module_top_nodes, type_ignores=[])
                _scan_node_scope(module_wrapper, None, None)

        return affected_funcs, query_dep_lines

    def _collect_schema_usage_links(
        self,
        table_variants: Set[Tuple[str, ...]],
        other_variants: Set[Tuple[str, ...]],
        target_models: Set[str],
        core_tables: Set[str],
        query_affected_funcs: Set[Tuple[Path, int]],
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> Set[str]:
        """Identify Pydantic schema names linked via route paths, ORM usage, or query functions."""
        linked_schemas: Set[str] = set()
        target_entity_names = target_models.union(core_tables)

        for fpath, tree in parsed_files:
            for node in ast.walk(tree):
                if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue

                route_path_matches = False
                route_schemas: Set[str] = set()

                for dec in node.decorator_list:
                    if isinstance(dec, ast.Call) and isinstance(dec.func, ast.Attribute):
                        if dec.func.attr.lower() in ("get", "post", "put", "delete", "patch", "api_route"):
                            path_str: Optional[str] = None
                            if dec.args and isinstance(dec.args[0], ast.Constant) and isinstance(dec.args[0].value, str):
                                path_str = dec.args[0].value
                            else:
                                for kw in dec.keywords:
                                    if kw.arg == "path" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                                        path_str = kw.value.value
                            if path_str:
                                path_tokens = _split_tokens(path_str)
                                t_score = _best_entity_match_len(path_tokens, table_variants)
                                o_score = _best_entity_match_len(path_tokens, other_variants)
                                if t_score > 0 and t_score > o_score:
                                    route_path_matches = True
                            for kw in dec.keywords:
                                if kw.arg == "response_model":
                                    route_schemas.update(_extract_type_names(kw.value))

                for arg in list(node.args.posonlyargs) + list(node.args.args) + list(node.args.kwonlyargs):
                    route_schemas.update(_extract_type_names(arg.annotation))
                route_schemas.update(_extract_type_names(node.returns))

                body_names: Set[str] = set()
                for sub in ast.walk(node):
                    if isinstance(sub, ast.Name):
                        body_names.add(sub.id)

                touches_target_entity = (
                    (fpath, node.lineno) in query_affected_funcs
                    or bool(body_names.intersection(target_entity_names))
                    or route_path_matches
                )

                if touches_target_entity:
                    linked_schemas.update(route_schemas)
                    for sub in ast.walk(node):
                        if isinstance(sub, ast.Call) and isinstance(sub.func, ast.Attribute):
                            if sub.func.attr in ("model_validate", "from_orm") and isinstance(sub.func.value, ast.Name):
                                linked_schemas.add(sub.func.value.id)
                        elif isinstance(sub, ast.Call) and isinstance(sub.func, ast.Name):
                            linked_schemas.add(sub.func.id)

        return linked_schemas

    def _scan_pydantic_schemas(
        self,
        table_name: str,
        column_name: str,
        target_models: Set[str],
        core_tables: Set[str],
        other_models: Set[str],
        other_core_tables: Set[str],
        other_tables: Set[str],
        query_affected_funcs: Set[Tuple[Path, int]],
        dependencies: List[Dict[str, Any]],
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> Set[str]:
        """
        Scan Python source files for Pydantic models mapped to table_name and containing column_name.
        """
        affected_schemas: Set[str] = set()

        # Build positive and negative entity token sets for table-to-schema disambiguation
        table_variants = _normalize_entity_variants(table_name)
        target_variants = set(table_variants)
        for name in target_models.union(core_tables):
            target_variants.update(_normalize_entity_variants(name))

        other_variants: Set[Tuple[str, ...]] = set()
        for name in other_tables.union(other_models).union(other_core_tables):
            other_variants.update(_normalize_entity_variants(name))
        # Remove exact overlaps so target keeps priority if names collide identically
        other_variants -= target_variants

        usage_linked = self._collect_schema_usage_links(
            table_variants=table_variants,
            other_variants=other_variants,
            target_models=target_models,
            core_tables=core_tables,
            query_affected_funcs=query_affected_funcs,
            parsed_files=parsed_files,
        )

        # Collect all Pydantic classes, their bases, explicit table links, and matching column lines
        all_schema_names: List[str] = []
        candidates: List[Tuple[Path, ast.ClassDef, int]] = []
        schema_bases: Dict[str, List[str]] = {}
        explicit_links: Dict[str, Optional[str]] = {}

        for fpath, tree in self._ordered_parsed_files("schemas.py", parsed_files):
            for node in tree.body:
                if isinstance(node, ast.ClassDef) and self._is_pydantic_class(node, fpath):
                    all_schema_names.append(node.name)
                    schema_bases[node.name] = [
                        bname for base in node.bases for bname in _extract_type_names(base)
                    ]
                    explicit_target: Optional[str] = None
                    matched_lineno: Optional[int] = None

                    for item in node.body:
                        if isinstance(item, ast.Assign):
                            for target in item.targets:
                                if isinstance(target, ast.Name) and target.id in ("__table__", "__tablename__", "orm_model", "model"):
                                    if isinstance(item.value, ast.Constant) and isinstance(item.value.value, str):
                                        explicit_target = item.value.value
                                    elif isinstance(item.value, ast.Name):
                                        explicit_target = item.value.id
                                if isinstance(target, ast.Name) and target.id == column_name:
                                    matched_lineno = item.lineno
                        elif isinstance(item, ast.AnnAssign):
                            if isinstance(item.target, ast.Name) and item.target.id == column_name:
                                matched_lineno = item.lineno
                        elif isinstance(item, ast.ClassDef) and item.name in ("Config", "Meta") and explicit_target is None:
                            for cfg_item in item.body:
                                if isinstance(cfg_item, ast.Assign):
                                    for cfg_t in cfg_item.targets:
                                        if isinstance(cfg_t, ast.Name) and cfg_t.id in ("__table__", "__tablename__", "table", "tablename", "orm_model", "model"):
                                            if isinstance(cfg_item.value, ast.Constant) and isinstance(cfg_item.value.value, str):
                                                explicit_target = cfg_item.value.value
                                            elif isinstance(cfg_item.value, ast.Name):
                                                explicit_target = cfg_item.value.id

                    explicit_links[node.name] = explicit_target
                    if matched_lineno is not None:
                        candidates.append((fpath, node, matched_lineno))

        # Determine which schemas map to table_name (including base schemas without the column)
        mapped_schema_names: Set[str] = set()
        for sname in all_schema_names:
            s_tokens = _split_tokens(sname)
            exp = explicit_links.get(sname)

            if exp is not None:
                if exp == table_name or exp in target_models or exp in core_tables:
                    mapped_schema_names.add(sname)
                continue

            target_score = _best_entity_match_len(s_tokens, target_variants)
            other_score = _best_entity_match_len(s_tokens, other_variants)

            if target_score > 0 and target_score >= other_score:
                mapped_schema_names.add(sname)
            elif sname in usage_linked and other_score == 0:
                mapped_schema_names.add(sname)

        # Propagate table mapping through Pydantic schema inheritance (e.g. UserBase -> UserRead)
        changed = True
        while changed:
            changed = False
            for sname in all_schema_names:
                if sname not in mapped_schema_names:
                    if any(b in mapped_schema_names for b in schema_bases.get(sname, [])):
                        mapped_schema_names.add(sname)
                        changed = True

        for fpath, node, lineno in candidates:
            if node.name in mapped_schema_names:
                affected_schemas.add(node.name)
                dependencies.append(
                    {
                        "name": f"{node.name}.{column_name}",
                        "type": "pydantic_schema",
                        "file": self._format_path(fpath),
                        "line": lineno,
                        "relationship": f"Serializes {table_name}.{column_name} attribute",
                        "description": f"Pydantic schema attribute mapped to {table_name}.{column_name} in {node.name}",
                    }
                )

        return affected_schemas

    def _scan_fastapi_routes(
        self,
        table_name: str,
        column_name: str,
        affected_schemas: Set[str],
        affected_models: Set[str],
        core_tables: Set[str],
        query_affected_funcs: Set[Tuple[Path, int]],
        query_dep_lines: Dict[Path, List[int]],
        dependencies: List[Dict[str, Any]],
        parsed_files: List[Tuple[Path, ast.Module]],
    ) -> None:
        """Scan Python source files for sync and async FastAPI endpoints consuming affected components."""
        target_names = affected_schemas.union(affected_models).union(core_tables)

        for fpath, tree in self._ordered_parsed_files("routes.py", parsed_files):
            for node in ast.walk(tree):
                if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    continue

                route_method: Optional[str] = None
                route_path: Optional[str] = None
                is_affected = False
                matched_target: Optional[str] = None
                match_reason: Optional[str] = None

                for decorator in node.decorator_list:
                    if isinstance(decorator, ast.Call) and isinstance(decorator.func, ast.Attribute):
                        method_name = decorator.func.attr.lower()
                        if method_name in ("get", "post", "put", "delete", "patch", "api_route"):
                            route_method = method_name.upper()
                            if route_method == "API_ROUTE":
                                route_method = "ROUTE"
                                for kw in decorator.keywords:
                                    if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)) and kw.value.elts:
                                        first_m = kw.value.elts[0]
                                        if isinstance(first_m, ast.Constant) and isinstance(first_m.value, str):
                                            route_method = first_m.value.upper()

                            if decorator.args and isinstance(decorator.args[0], ast.Constant) and isinstance(decorator.args[0].value, str):
                                route_path = decorator.args[0].value
                            else:
                                for kw in decorator.keywords:
                                    if kw.arg == "path" and isinstance(kw.value, ast.Constant) and isinstance(kw.value.value, str):
                                        route_path = kw.value.value

                            for kw in decorator.keywords:
                                if kw.arg == "response_model":
                                    for val_name in _extract_type_names(kw.value):
                                        if val_name in target_names:
                                            is_affected = True
                                            matched_target = val_name
                                            match_reason = f"Declares response_model={val_name}"
                                            break

                if not (route_method and route_path):
                    continue

                # Inspect return type annotation (e.g. -> UserResponse or -> list[UserResponse])
                if not is_affected and node.returns:
                    for ret_name in _extract_type_names(node.returns):
                        if ret_name in target_names:
                            is_affected = True
                            matched_target = ret_name
                            match_reason = f"Declares return type {ret_name}"
                            break

                # Inspect parameter annotations (including posonly, standard, kwonly)
                if not is_affected:
                    all_args = (
                        list(node.args.posonlyargs)
                        + list(node.args.args)
                        + list(node.args.kwonlyargs)
                    )
                    for arg in all_args:
                        if arg.annotation:
                            for ann_name in _extract_type_names(arg.annotation):
                                if ann_name in target_names:
                                    is_affected = True
                                    matched_target = ann_name
                                    match_reason = f"Accepts parameter type {ann_name}"
                                    break
                        if is_affected:
                            break

                # Inspect route body for direct query/model/schema dependencies
                if not is_affected and (fpath, node.lineno) in query_affected_funcs:
                    is_affected = True
                    match_reason = f"Queries {table_name}.{column_name} directly"

                if not is_affected:
                    end_lineno = getattr(node, "end_lineno", None) or node.lineno
                    if any(node.lineno <= ln <= end_lineno for ln in query_dep_lines.get(fpath, ())):
                        is_affected = True
                        match_reason = f"Queries {table_name}.{column_name} directly"

                if not is_affected:
                    for sub in ast.walk(node):
                        if isinstance(sub, ast.Attribute) and sub.attr == column_name and isinstance(sub.value, ast.Name):
                            if sub.value.id in affected_models:
                                is_affected = True
                                matched_target = f"{sub.value.id}.{column_name}"
                                match_reason = f"References {matched_target}"
                                break
                        elif isinstance(sub, ast.Name) and sub.id in affected_schemas:
                            is_affected = True
                            matched_target = sub.id
                            match_reason = f"Uses schema {sub.id}"
                            break

                if is_affected:
                    async_prefix = "Async " if isinstance(node, ast.AsyncFunctionDef) else ""
                    dependencies.append(
                        {
                            "name": f"{route_method} {route_path}",
                            "type": "fastapi_route",
                            "file": self._format_path(fpath),
                            "line": node.lineno,
                            "relationship": match_reason or (f"Declares response_model={matched_target}" if matched_target else "Consumes affected schema"),
                            "description": f"{async_prefix}FastAPI route handler ({match_reason})" if match_reason else f"{async_prefix}FastAPI route handler",
                        }
                    )

    def build_dependency_graph(
        self,
        changed_object: str,
        dependencies: Optional[List[Dict[str, Any]]] = None,
        db_type: str = "PostgreSQL",
    ) -> Dict[str, Any]:
        """
        Build a structured graph representation (nodes & edges) mapping database objects
        to application code components.
        """
        if dependencies is None:
            extracted = self.extract_dependencies(changed_object)
            dependencies = extracted["dependencies"]

        builder = GraphBuilder(db_type=db_type)
        return builder.build_graph(changed_object=changed_object, dependencies=dependencies)
