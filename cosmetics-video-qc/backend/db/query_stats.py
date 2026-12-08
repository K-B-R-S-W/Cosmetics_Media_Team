import argparse
import json
from db.client import get_db

def get_dashboard_metrics():
    db = get_db()
    try:
        v_res = db.table("videos").select("id", count="exact").execute()
        v_count = v_res.count or 0

        f_total_res = db.table("findings").select("id", count="exact").execute()
        findings_total = f_total_res.count or 0

        mf_res = db.table("findings").select("id", count="exact").in_("severity", ["MUST_FIX", "must_fix"]).execute()
        must_fix = mf_res.count or 0
        must_fix_rate = f"{(must_fix / findings_total * 100):.1f}%" if findings_total > 0 else "0.0%"

        rep_total_res = db.table("reports").select("id", count="exact").execute()
        total_reports = rep_total_res.count or 0
        if total_reports > 0:
            pass_res = db.table("reports").select("id", count="exact").eq("verdict", "READY").execute()
            pass_count = pass_res.count or 0
            avg_score = f"{(pass_count / total_reports * 100):.0f}%"
        else:
            avg_score = "--"

        try:
            reports_data = db.table("reports").select(
                "id, video_id, verdict, must_fix_count, recommended_count, strategic_count, created_at, videos(filename, created_at)"
            ).order("created_at", desc=True).limit(5).execute().data or []
        except Exception:
            reports_data = db.table("reports").select(
                "id, video_id, verdict, must_fix_count, recommended_count, strategic_count, created_at"
            ).order("created_at", desc=True).limit(5).execute().data or []

        recent = []
        for r in reports_data:
            v_info = r.get("videos") or {}
            recent.append({
                "id": r.get("id"),
                "videoId": r.get("video_id"),
                "filename": v_info.get("filename") or "Unknown video",
                "verdict": (r.get("verdict") or "").upper(),
                "mustFix": r.get("must_fix_count") or 0,
                "recommended": r.get("recommended_count") or 0,
                "date": v_info.get("created_at") or r.get("created_at"),
            })

        calibration_mape = "--"
        try:
            act_res = (
                db.table("prediction_actuals")
                .select("actual_views, link_generation, status, prediction_runs(p50_views, link_generation, is_test)")
                .limit(200)
                .execute()
            )
            act_data = act_res.data or []
            if act_data:
                sum_ape = 0.0
                count = 0
                for item in act_data:
                    pr = item.get("prediction_runs") or {}
                    if not pr or pr.get("is_test"):
                        continue
                    if item.get("status") != "on_time":
                        continue
                    if int(item.get("link_generation") or 0) != int(pr.get("link_generation") or 0):
                        continue
                    act_val = float(item.get("actual_views") or 0)
                    pred_val = float(pr.get("p50_views") or 0)
                    if act_val > 0 and pred_val > 0:
                        sum_ape += (abs(act_val - pred_val) / act_val) * 100.0
                        count += 1
                if count > 0:
                    calibration_mape = f"{(sum_ape / count):.1f}%"
        except Exception:
            pass

        return {
            "videosAnalyzed": v_count,
            "mustFixRate": must_fix_rate,
            "avgQcScore": avg_score,
            "calibrationMape": calibration_mape,
            "presenters": [],
            "recentReports": recent,
        }
    except Exception as e:
        return {
            "videosAnalyzed": 0,
            "mustFixRate": "0.0%",
            "avgQcScore": "--",
            "calibrationMape": "--",
            "presenters": [],
            "recentReports": [],
            "error": str(e),
        }

def get_competitor_metrics(platform="all"):
    db = get_db()
    try:
        base_query = db.table("competitor_posts").select("id", count="exact")
        if platform != "all":
            base_query = base_query.eq("platform", platform.lower())
        posts_count_res = base_query.execute()
        total_posts = posts_count_res.count or 0

        scraper_status = "STANDBY"
        last_run = "Recent" if total_posts > 0 else "Not run yet"
        try:
            run_res = db.table("scraper_runs").select("status, started_at").eq("status", "running").order("started_at", desc=True).limit(1).execute()
            if run_res.data:
                scraper_status = "RUNNING"

            last_res = db.table("scraper_runs").select("finished_at").not_.is_("finished_at", "null").order("finished_at", desc=True).limit(1).execute()
            if last_res.data and last_res.data[0].get("finished_at"):
                raw_ts = str(last_res.data[0]["finished_at"])
                last_run = raw_ts.replace("T", " ")[:19]
        except Exception:
            pass

        data_query = db.table("competitor_posts").select(
            "id, platform, competitor_name, post_url, posted_at, views, likes, comments, shares, caption, hashtags"
        )
        if platform != "all":
            data_query = data_query.eq("platform", platform.lower())
        rows = data_query.order("likes", desc=True).limit(50).execute().data or []

        posts = [
            {
                "id": r.get("id"),
                "platform": r.get("platform"),
                "competitor": r.get("competitor_name"),
                "url": r.get("post_url") or "#",
                "date": r.get("posted_at") or "Recent",
                "views": r.get("views") or 0,
                "likes": r.get("likes") or 0,
                "comments": r.get("comments") or 0,
                "shares": r.get("shares") or 0,
                "caption": r.get("caption") or "",
                "hashtags": r.get("hashtags") or "",
            }
            for r in rows
        ]

        return {
            "status": scraper_status,
            "lastRun": last_run,
            "postsIngested": total_posts,
            "posts": posts,
        }
    except Exception as e:
        return {
            "status": "STANDBY",
            "lastRun": "Not run yet",
            "postsIngested": 0,
            "posts": [],
            "error": str(e),
        }

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dashboard", action="store_true")
    parser.add_argument("--competitors", action="store_true")
    parser.add_argument("--platform", default="all")
    args = parser.parse_args()

    if args.dashboard:
        print(json.dumps(get_dashboard_metrics()))
    elif args.competitors:
        print(json.dumps(get_competitor_metrics(args.platform)))
