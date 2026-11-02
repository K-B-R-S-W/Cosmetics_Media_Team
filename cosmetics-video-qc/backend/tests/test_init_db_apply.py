from unittest.mock import MagicMock, patch

from db import init_db as init_mod

DSN = "postgresql://postgres:secret@example.invalid:5432/postgres"


def _connection():
    connection = MagicMock()
    cursor = connection.cursor.return_value.__enter__.return_value
    return connection, cursor


def test_apply_commits_a_plain_script(tmp_path):
    sql_file = tmp_path / "plain.sql"
    sql_file.write_text("CREATE TABLE IF NOT EXISTS t (id int);\n", encoding="utf-8")
    connection, cursor = _connection()

    with patch.object(init_mod, "_direct_dsn", return_value=DSN), \
            patch.object(init_mod, "_connect", return_value=connection):
        assert init_mod.apply_sql(str(sql_file)) is True

    cursor.execute.assert_called_once()
    assert "CREATE TABLE" in cursor.execute.call_args[0][0]
    assert connection.autocommit is False
    connection.commit.assert_called_once()
    connection.rollback.assert_not_called()
    connection.close.assert_called_once()


def test_apply_lets_the_script_own_its_transaction(tmp_path):
    sql_file = tmp_path / "wrapped.sql"
    sql_file.write_text("BEGIN;\nSELECT 1;\nCOMMIT;\n", encoding="utf-8")
    connection, cursor = _connection()

    with patch.object(init_mod, "_direct_dsn", return_value=DSN), \
            patch.object(init_mod, "_connect", return_value=connection):
        assert init_mod.apply_sql(str(sql_file)) is True

    cursor.execute.assert_called_once()
    assert connection.autocommit is True
    connection.commit.assert_not_called()
    connection.rollback.assert_not_called()


def test_apply_rolls_back_and_reports_on_error(tmp_path, capsys):
    sql_file = tmp_path / "broken.sql"
    sql_file.write_text("BEGIN;\nSELECT broken_column;\nCOMMIT;\n", encoding="utf-8")
    connection, cursor = _connection()
    cursor.execute.side_effect = Exception("column \"broken_column\" does not exist")

    with patch.object(init_mod, "_direct_dsn", return_value=DSN), \
            patch.object(init_mod, "_connect", return_value=connection):
        assert init_mod.apply_sql(str(sql_file)) is False

    connection.rollback.assert_called_once()
    connection.commit.assert_not_called()
    connection.close.assert_called_once()
    error = capsys.readouterr().err
    assert "broken.sql" in error
    assert "broken_column" in error
    assert "secret" not in error


def test_apply_refuses_a_missing_file():
    with patch.object(init_mod, "_connect") as connect:
        assert init_mod.apply_sql("does/not/exist.sql") is False
    connect.assert_not_called()


def test_apply_refuses_without_a_dsn(tmp_path):
    sql_file = tmp_path / "plain.sql"
    sql_file.write_text("SELECT 1;\n", encoding="utf-8")

    with patch.object(init_mod, "_direct_dsn", return_value=""), \
            patch.object(init_mod, "_connect") as connect:
        assert init_mod.apply_sql(str(sql_file)) is False
    connect.assert_not_called()


def _db_with_existing_keys(keys):
    db = MagicMock()
    table = db.table.return_value
    table.select.return_value.eq.return_value.limit.return_value.execute.return_value = MagicMock(
        data=[{"key": key} for key in keys]
    )
    return db, table


def test_seed_deploy_gate_inserts_only_when_missing():
    db, table = _db_with_existing_keys([])

    assert init_mod.seed_deploy_gate(db) is True
    table.insert.assert_called_once()
    record = table.insert.call_args[0][0]
    assert record["key"] == "__system_deploy_paused"
    assert record["value"] == {"paused": False}


def test_seed_deploy_gate_keeps_an_existing_row():
    db, table = _db_with_existing_keys(["__system_deploy_paused"])

    assert init_mod.seed_deploy_gate(db) is False
    table.insert.assert_not_called()
