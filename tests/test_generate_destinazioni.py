import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

from generate_destinazioni import get_coordinate, get_tipo_destinazione, main, parse_filename


class DestinationFilenameTests(unittest.TestCase):
    def test_parse_filename(self):
        cases = {
            'USA_New_York_3.jpeg': ('USA', 'New_York'),
            'USA_South_Bend.jpeg': ('USA', 'South_Bend'),
            'Giappone_1.jpeg': ('Giappone', None),
            'Palestina.jpeg': ('Palestina', None),
            'PrincipatoDiMonaco_2.jpeg': ('PrincipatoDiMonaco', None),
            'PrincipatoDiMonaco_Montecarlo.jpeg': ('PrincipatoDiMonaco', 'Montecarlo'),
            'Estonia_Pa\u0308a\u0308sku\u0308la.jpeg': ('Estonia', 'Pääsküla'),
        }
        for filename, expected in cases.items():
            with self.subTest(filename=filename):
                self.assertEqual(parse_filename(filename), expected)

    def test_coordinate_lookup(self):
        cases = [
            ('Estonia', 'Pa\u0308a\u0308sku\u0308la', [59.3561, 24.6417]),
            ('SudAfrica', 'CapeTown', [-33.9249, 18.4241]),
            ('Peru', 'Lima', [-12.0464, -77.0428]),
            ('PrincipatoDiMonaco', None, [43.7384, 7.4246]),
            ('USA', 'South_Bend', [41.6764, -86.2520]),
            ('USA', 'Lowell', [42.6334, -71.3162]),
            ('Giappone', None, [35.6762, 139.6503]),
            ('Sconosciuto', 'Inesistente', None),
        ]
        for country, city, expected in cases:
            with self.subTest(country=country, city=city):
                self.assertEqual(get_coordinate(country, city), expected)

    def test_compact_country_classification(self):
        self.assertEqual(get_tipo_destinazione('PrincipatoDiMonaco', None), 'estero_europa')
        self.assertEqual(get_tipo_destinazione('CongoBelga', 'Elisabethville'), 'coloniale')

    def test_generated_records_and_unknown_coordinates(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            images = root / 'static/jpeg/destinazioni'
            images.mkdir(parents=True)
            for filename in ('USA_New_York_1.jpeg', 'Giappone_1.jpeg', 'Sconosciuto.jpeg'):
                (images / filename).touch()
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                original_dir = os.getcwd()
                try:
                    os.chdir(temp_dir)
                    main()
                finally:
                    os.chdir(original_dir)
            records = json.loads((root / 'destinazioni_data.json').read_text(encoding='utf-8'))
            self.assertEqual(len(records), 2)
            by_country = {record['paese']: record for record in records}
            self.assertEqual(by_country['USA']['citta'], 'New York')
            self.assertEqual(by_country['USA']['immagine'], '/static/jpeg/destinazioni/USA_New_York_1.jpeg')
            self.assertIsNone(by_country['Giappone']['citta'])
            self.assertIn('Sconosciuto.jpeg', output.getvalue())


if __name__ == '__main__':
    unittest.main()
