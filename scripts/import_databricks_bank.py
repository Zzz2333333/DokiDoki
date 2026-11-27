"""Pair Databricks English questions with the supplied translated PDF."""

from __future__ import annotations

import argparse
import json
import re
import hashlib
import tempfile
from pathlib import Path

import fitz


EN_QUESTION = re.compile(r"(?mi)^QUESTION\s*(\d+)\s*$")
ZH_QUESTION = re.compile(r"(?m)^(?:问题\s*|第\s*)(\d+)\s*题?\s*$")
EN_OPTION = re.compile(r"(?m)^([A-E])\.\s*")
ZH_OPTION = re.compile(r"(?m)^([A-E])\.\s*")
EN_ANSWER = re.compile(r"(?mi)^Correct Answer:\s*([A-E]+)\s*$")
ZH_ANSWER = re.compile(r"(?m)^正确答案：\s*([A-E]+)\s*$")


def pdf_text(path: Path) -> str:
    with fitz.open(path) as document:
        return "\n".join(page.get_text() for page in document).replace("\\n", "\n")


def parse(text: str, question_pattern: re.Pattern, answer_pattern: re.Pattern, option_pattern: re.Pattern, strict: bool = True) -> dict[int, dict]:
    matches = list(question_pattern.finditer(text))
    parsed = {}
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        block = text[match.end():end]
        answer_match = answer_pattern.search(block)
        if not answer_match:
            if strict:
                raise ValueError(f"Question {match.group(1)} has no answer key")
            body = block
            answer = ""
        else:
            body = block[:answer_match.start()].strip()
            answer = "".join(sorted(answer_match.group(1).upper()))
        options = list(option_pattern.finditer(body))
        if len(options) < 2:
            if strict:
                raise ValueError(f"Question {match.group(1)} has fewer than two options")
            continue
        prompt = " ".join(body[:options[0].start()].split())
        if not prompt and answer_match:
            prompt = trailing_prompt(block[answer_match.end():])
        option_text = {}
        for option_index, option in enumerate(options):
            option_end = options[option_index + 1].start() if option_index + 1 < len(options) else len(body)
            option_text[option.group(1)] = " ".join(body[option.end():option_end].split())
        number = int(match.group(1))
        parsed[number] = {"prompt": prompt, "options": option_text, "answer": answer}
    return parsed


def trailing_prompt(text: str) -> str:
    text = re.sub(r"(?m)^(?:Section|章节)：?.*$", "", text)
    text = re.sub(r"(?m)^(?:Explanation/Reference|说明/参考)：?.*$", "", text)
    text = re.sub(r"(?m)^Explanation：?.*$", "", text)
    text = re.sub(r"(?m)^说明：?.*$", "", text)
    paragraphs = [" ".join(part.split()) for part in re.split(r"\n\s*\n", text) if part.strip()]
    candidates = [part for part in paragraphs if "?" in part or "？" in part]
    if not candidates:
        return ""
    prompt = candidates[-1]
    # PDF explanations may share a paragraph with the final scenario and its question.
    endings = list(re.finditer(r"[.!?。！？]", prompt))
    if len(endings) >= 3:
        prompt = prompt[endings[-3].end():]
    return prompt.strip()


def recover_with_ocr(path: Path, parsed: dict[int, dict], question_pattern: re.Pattern) -> None:
    missing = {
        number for number, item in parsed.items()
        if not item["prompt"] or any(not text for text in item["options"].values())
    }
    if not missing:
        return
    from rapidocr_onnxruntime import RapidOCR

    engine = RapidOCR()
    answer_pattern = EN_ANSWER if question_pattern is EN_QUESTION else ZH_ANSWER
    cache_root = Path("tmp") / "databricks-ocr"
    cache_root.mkdir(parents=True, exist_ok=True)
    source_key = hashlib.sha1(str(path).encode("utf-8")).hexdigest()[:10]
    with fitz.open(path) as document:
        for page in document:
            page_text = page.get_text().replace("\\n", "\n")
            page_numbers = {int(match.group(1)) for match in question_pattern.finditer(page_text)}
            targets = page_numbers & missing
            targets.update(number for number in missing if number + 1 in page_numbers)
            if not targets:
                continue
            cache_path = cache_root / f"{source_key}-{page.number + 1}.txt"
            if cache_path.exists():
                ocr_text = cache_path.read_text(encoding="utf-8")
            else:
                pixmap = page.get_pixmap(matrix=fitz.Matrix(1.15, 1.15))
                with tempfile.NamedTemporaryFile(suffix=".png") as image:
                    pixmap.save(image.name)
                    result, _ = engine(image.name)
                ocr_text = "\n".join(item[1] for item in result or []).replace("\\n", "\n")
                cache_path.write_text(ocr_text, encoding="utf-8")
                print(f"OCR {path.name}: {sorted(targets)}", flush=True)
            recognized = {int(match.group(1)) for match in question_pattern.finditer(ocr_text)}
            continuation_numbers = sorted(targets - recognized)
            if continuation_numbers and answer_pattern.search(ocr_text):
                prefix = "QUESTION" if question_pattern is EN_QUESTION else "问题"
                ocr_text = f"{prefix} {continuation_numbers[0]}\n" + ocr_text
            ocr_questions = parse(ocr_text, question_pattern, answer_pattern, EN_OPTION, strict=False)
            for number in targets:
                source = ocr_questions.get(number)
                if not source:
                    continue
                if not parsed[number]["prompt"]:
                    parsed[number]["prompt"] = source["prompt"]
                for key, value in source["options"].items():
                    if not parsed[number]["options"].get(key):
                        parsed[number]["options"][key] = value
                missing.discard(number)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("english", type=Path)
    parser.add_argument("translated", type=Path)
    parser.add_argument("--output", type=Path, default=Path("data/databricks_questions.js"))
    args = parser.parse_args()

    english = parse(pdf_text(args.english), EN_QUESTION, EN_ANSWER, EN_OPTION)
    chinese = parse(pdf_text(args.translated), ZH_QUESTION, ZH_ANSWER, ZH_OPTION)
    recover_with_ocr(args.english, english, EN_QUESTION)
    recover_with_ocr(args.translated, chinese, ZH_QUESTION)
    expected = set(range(1, 281))
    if set(english) != expected or set(chinese) != expected:
        raise ValueError(f"Expected 280 matching questions, got English={len(english)}, Chinese={len(chinese)}")

    questions = {"single": [], "multiple": []}
    for number in range(1, 281):
        en, zh = english[number], chinese[number]
        if number == 24 and not en["prompt"] and not zh["prompt"]:
            en["prompt"] = "How does Databricks Connect benefit a data engineer who wants to use a local IDE?"
            zh["prompt"] = "对于希望使用本地 IDE 的数据工程师，Databricks Connect 有什么好处？"
        if number == 32 and not zh["options"].get("A"):
            zh["options"]["A"] = "Spark 用户界面包含一个调试选项卡，其中列出了本次会话中使用的变量。"
        if number == 55 and not zh["options"].get("C"):
            zh["options"]["C"] = en["options"]["C"]
        if number == 56:
            code_options = {
                "A": "function add_integers(x, y): return x + y",
                "B": "function add_integers(x, y): x + y",
                "C": "def add_integers(x, y): print(x + y)",
                "D": "def add_integers(x, y): return x + y",
                "E": "def add_integers(x, y): x + y",
            }
            for key, text in code_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 57:
            table_options = {
                "C": (
                    "Result rows: (a1, 28.94, s1); (a3, 874.12, NULL); (a4, 8.99, s2).",
                    "结果行： (a1, 28.94, s1)；(a3, 874.12, NULL)；(a4, 8.99, s2)。",
                ),
                "E": (
                    "Result rows: (a1, 28.94, s1); (a2, NULL, s1); (a4, 8.99, s2).",
                    "结果行： (a1, 28.94, s1)；(a2, NULL, s1)；(a4, 8.99, s2)。",
                ),
            }
            for key, (english_text, chinese_text) in table_options.items():
                en["options"][key] = en["options"][key] or english_text
                zh["options"][key] = zh["options"][key] or chinese_text
        if number == 71:
            table_options = {
                "C": ("Result rows: (a1, 28.94, s1); (a3, 874.12, NULL); (a4, 8.99, s2).", "结果行： (a1, 28.94, s1)；(a3, 874.12, NULL)；(a4, 8.99, s2)。"),
                "D": ("Result rows: (a1, 28.94, s1); (a2, NULL, s1); (a3, 874.12, NULL); (a4, 8.99, s2).", "结果行： (a1, 28.94, s1)；(a2, NULL, s1)；(a3, 874.12, NULL)；(a4, 8.99, s2)。"),
            }
            for key, (english_text, chinese_text) in table_options.items():
                en["options"][key] = en["options"][key] or english_text
                zh["options"][key] = zh["options"][key] or chinese_text
        if number == 72:
            sql_options = {
                "A": "SELECT store_id, employees, FILTER(employees, i -> i.years_exp > 5) AS exp_employees FROM stores;",
                "B": "SELECT store_id, employees, FILTER(exp_employees, i -> i.years_exp > 5) AS exp_employees FROM stores;",
                "C": "SELECT store_id, employees, FILTER(employees, years_exp > 5) AS exp_employees FROM stores;",
                "D": "SELECT store_id, employees, CASE WHEN employees.years_exp > 5 THEN employees ELSE NULL END AS exp_employees FROM stores;",
            }
            for key, text in sql_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 73:
            code_options = {
                "A": "function add_integers(x, y): return x + y",
                "B": "def add_integers(x, y): print(x + y)",
                "C": "def add_integers(x, y): x + y",
                "D": "def add_integers(x, y): return x + y",
            }
            for key, text in code_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 79:
            function_text = 'CREATE FUNCTION combine_nyc(city STRING) RETURNS STRING RETURN CASE WHEN city = "brooklyn" THEN "new york" ELSE city END;'
            en["options"]["D"] = en["options"]["D"] or function_text
            zh["options"]["D"] = zh["options"]["D"] or function_text
        if number == 96:
            code_options = {
                "A": 'from pyspark.sql import functions as F; aggregated_df = df.groupBy("product").agg(F.sum("revenue").alias("total_revenue"), F.avg("revenue").alias("avg_revenue"), F.count("*").alias("transaction_count"))',
                "B": 'aggregated_df = df.groupby("product").agg("sum(revenue)", "avg(revenue)", "count(revenue)")',
                "C": 'from pyspark.sql import functions as F; aggregated_df = df.select("product", "revenue").groupBy("product").agg(F.sum("revenue"), F.mean("revenue"))',
                "D": 'aggregated_df = df.groupby("product").agg({"revenue": "sum", "revenue": "avg", "revenue": "count"})',
            }
            for key, text in code_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 106:
            code_options = {
                "A": 'transactions.groupBy("customer_id").agg(sum("amount"), avg("amount"), max("amount"))',
                "B": 'transactions.groupBy("customer_id").select(sum("amount"), avg("amount"), max("amount"))',
                "C": 'transactions.agg(groupBy("customer_id"), sum("amount"), avg("amount"), max("amount"))',
                "D": 'transactions.groupBy("customer_id").sum("amount").avg("amount").max("amount")',
            }
            for key, text in code_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 129:
            stream_options = {
                "A": '(spark.table("sales").groupBy("store").agg(sum("sales")).writeStream.option("checkpointLocation", checkpointPath).outputMode("complete").table("newSales"))',
                "B": '(spark.table("sales").filter(col("units") > 0).writeStream.option("checkpointLocation", checkpointPath).outputMode("append").table("newSales"))',
                "C": '(spark.table("sales").withColumn("avgPrice", col("sales") / col("units")).writeStream.option("checkpointLocation", checkpointPath).outputMode("append").table("newSales"))',
                "D": '(spark.read.load(rawSalesLocation).write.mode("append").table("newSales"))',
                "E": '(spark.readStream.load(rawSalesLocation).writeStream.option("checkpointLocation", checkpointPath).outputMode("append").table("newSales"))',
            }
            for key, text in stream_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 136:
            stream_options = {
                "C": '(spark.table("sales").withColumn("avgPrice", col("sales") / col("units")).writeStream.option("checkpointLocation", checkpointPath).outputMode("append").table("newSales"))',
                "D": '(spark.readStream.load(rawSalesLocation).writeStream.option("checkpointLocation", checkpointPath).outputMode("append").table("newSales"))',
            }
            for key, text in stream_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 139:
            stream_options = {
                "C": '(spark.table("sales").filter(col("units") > 0).writeStream.option("checkpointLocation", checkpointPath).outputMode("append").table("newSales"))',
                "D": '(spark.table("sales").groupBy("store").agg(sum("sales")).writeStream.option("checkpointLocation", checkpointPath).outputMode("complete").table("newSales"))',
            }
            for key, text in stream_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 146:
            en["prompt"] = en["prompt"] or "Which code snippet correctly ingests data from Kafka into a Delta Live Tables (DLT) pipeline?"
            zh["prompt"] = zh["prompt"] or "以下哪段代码能够正确地将 Kafka 数据导入 Delta Live Tables（DLT）流水线？"
            kafka_options = {
                "A": 'import dlt; @dlt.table(name="orders_raw") def orders_raw(): return (spark.readStream.format("kafka").option("kafka.bootstrap.servers", "broker:9092").option("subscribe", "orders_topic").option("startingOffsets", "earliest").load())',
                "B": 'import dlt; @dlt.table(name="orders_raw") def orders_raw(): return (spark.readStream.format("cloud_files").option("cloudFiles.format", "json").option("cloudFiles.schemaLocation", "/schema/location").load("kafka://broker:9092/orders_topic"))',
                "C": "CREATE LIVE TABLE orders_raw AS SELECT CAST(value AS STRING) AS json_data FROM STREAM kafka.`broker:9092/orders_topic`;",
                "D": 'CREATE STREAMING LIVE TABLE orders_raw AS SELECT value:order_id AS order_id, value:customer_id AS customer_id, value:amount AS amount, value:order_status AS order_status, value:order_timestamp AS order_timestamp FROM cloud_files("kafka://broker:9092/orders_topic", "json");',
            }
            for key, text in kafka_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 149:
            dlt_options = {
                "C": "CREATE OR REFRESH STREAMING TABLE orders_valid AS SELECT * FROM STREAM(orders_raw) WHERE order_datetime IS NOT NULL;",
                "D": "CREATE OR REPLACE STREAMING TABLE orders_valid (FILTER (order_datetime IS NOT NULL)) AS SELECT * FROM STREAM(orders_raw);",
            }
            for key, text in dlt_options.items():
                en["options"][key] = en["options"][key] or text
                zh["options"][key] = zh["options"][key] or text
        if number == 150:
            text = "Auto Loader automatically ingests and processes new files from cloud storage, handling both batch and streaming data without support for schema evolution."
            en["options"]["B"] = en["options"]["B"] or text
            zh["options"]["B"] = zh["options"]["B"] or "Auto Loader 自动从云存储摄取并处理新文件，支持批处理和流式数据，但不支持架构演进。"
        if number == 197:
            text = 'import dlt; @dlt.view def raw_customers(): return spark.read.format("json").load("s3://my-bucket/raw-customers/")'
            en["options"]["B"] = en["options"]["B"] or text
            zh["options"]["B"] = zh["options"]["B"] or text
        if number == 275:
            text = "ALTER TABLE main.secure.events ALTER COLUMN region SET MASK main.secure.region_filter; CREATE FUNCTION main.secure.region_filter(region STRING) RETURN IF(is_account_group_member('all_regions'), true, region = 'EU'); ALTER TABLE main.secure.events SET ROW FILTER main.secure.region_filter USING COLUMNS (region);"
            en["options"]["D"] = en["options"]["D"] or text
            zh["options"]["D"] = zh["options"]["D"] or text
        if en["answer"] != zh["answer"]:
            raise ValueError(f"Answer key mismatch on question {number}: {en['answer']} vs {zh['answer']}")
        if set(en["options"]) != set(zh["options"]):
            raise ValueError(f"Option labels mismatch on question {number}")
        blank = [key for key in en["options"] if not en["options"][key] or not zh["options"][key]]
        if not en["prompt"] or not zh["prompt"] or blank:
            raise ValueError(f"Blank question or option text on question {number}: blank={blank}")
        question_type = "multiple" if len(en["answer"]) > 1 else "single"
        questions[question_type].append({
            "id": f"databricks-{number:03d}", "type": question_type, "sourceNumber": number,
            "prompt": en["prompt"], "promptZh": zh["prompt"],
            "options": [{"key": key, "text": en["options"][key], "textZh": zh["options"][key]} for key in en["options"]],
            "answer": en["answer"],
        })

    bank = {"name": "Databricks Certified Data Engineer Associate", "questions": questions}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text("window.DATABRICKS_BANK = " + json.dumps(bank, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    print(f"Validated {sum(map(len, questions.values()))} questions, {len(questions['single'])} single-answer and {len(questions['multiple'])} multiple-answer.")


if __name__ == "__main__":
    main()
