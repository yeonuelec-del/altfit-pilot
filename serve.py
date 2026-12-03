"""로컬 확인용 서버: 브라우저가 파일을 캐시하지 않게 해서 수정 사항이 바로 보이도록 합니다.

사용법:  python serve.py        → http://localhost:8000
        python serve.py 8080   → 다른 포트
"""
import functools
import http.server
import os
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Expires", "0")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    root = os.path.dirname(os.path.abspath(__file__))
    handler = functools.partial(NoCacheHandler, directory=root)
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print(f"Serving {root} at http://localhost:{port} (no-cache)")
        httpd.serve_forever()
