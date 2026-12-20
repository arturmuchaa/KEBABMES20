"""Lista ścieżek API niezależna od wersji FastAPI.

Nowsze FastAPI trzyma dołączone routery jako `_IncludedRouter` (bez `.path`),
więc `app.routes` nie daje już płaskiej listy. Schemat OpenAPI jest płaski
w każdej wersji i zachowuje kolejność rejestracji tras.
"""


def sciezki_api(app, metoda=None):
    paths = app.openapi()["paths"]
    if metoda is None:
        return list(paths)
    m = metoda.lower()
    return [p for p, ops in paths.items() if m in ops]
