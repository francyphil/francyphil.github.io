# francyphil.github.io
Demosite

Before to commit/release run release.sh batch file. It:
- update site statistics running static/statistics/site_stats.py
- update destination map points with generate_destinazioni.py

Destination files in `static/jpeg/destinazioni/` use
`Paese_Località[_numero].ext`, for example `USA_New_York_1.jpeg` and
`USA_New_York_2.jpeg`. Use a compact country name (such as
`PrincipatoDiMonaco`), underscores for multiword localities, and a
progressive number for every file when there are multiple files for the same
country and locality, regardless of extension. If the locality is unknown,
use `Paese[_numero].ext`; if only a region is known, retain the region as
the locality. Historical territory names can be retained. Add coordinates to
`COORDINATE_DB` in `generate_destinazioni.py` when adding a location that is
not already present, then rerun the generator from the repository root.
