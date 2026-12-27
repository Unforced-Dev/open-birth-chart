/**
 * Place and historical timezone resolution for Natal.
 *
 * - Fast embedded offline world city/timezone index (deterministic, zero external flakiness).
 * - Global Open-Meteo geocoder fallback for towns and suburbs the index lacks (off unless
 *   `env.ENABLE_EXTERNAL_GEOCODE === 'true'` or a `fetchImpl` is passed; tests stay offline).
 * - Deterministic historical UTC offset and DST ambiguity lookup via `@natal/contract`
 *   (`utcOffsetFor` / `wallTimeStatus`, backed by `Intl.DateTimeFormat`).
 *
 * Serves `GET /api/v1/places?q=...&date=...&time=...` and exports `resolvePlace(...)`
 * for shared use by exports, JSON API, and MCP's `resolve_place` tool.
 */

import { parseDate, utcOffsetFor, wallTimeStatus } from '@natal/contract';

// [name, region, country, lat, lon, iana, aliases]
// Ordering invariant: when two cities share a name, list the primary/larger city first
// so unqualified queries prefer it, while qualified queries ("London, Ontario", "Paris, TX")
// resolve deterministically to the exact city offline.
const CITY_TABLE = [
  // United States — Major metros, capitals, regional & disambiguation cities
  ['New York', 'New York', 'United States', 40.7128, -74.006, 'America/New_York', ['nyc', 'manhattan', 'brooklyn', 'queens', 'bronx', 'ny', 'usa', 'us']],
  ['Los Angeles', 'California', 'United States', 34.0522, -118.2437, 'America/Los_Angeles', ['la', 'ca', 'usa', 'us']],
  ['Chicago', 'Illinois', 'United States', 41.8781, -87.6298, 'America/Chicago', ['il', 'usa', 'us']],
  ['Houston', 'Texas', 'United States', 29.7604, -95.3698, 'America/Chicago', ['tx', 'usa', 'us']],
  ['Phoenix', 'Arizona', 'United States', 33.4484, -112.074, 'America/Phoenix', ['az', 'usa', 'us']],
  ['Philadelphia', 'Pennsylvania', 'United States', 39.9526, -75.1652, 'America/New_York', ['philly', 'pa', 'usa', 'us']],
  ['San Antonio', 'Texas', 'United States', 29.4241, -98.4936, 'America/Chicago', ['tx', 'usa', 'us']],
  ['San Diego', 'California', 'United States', 32.7157, -117.1611, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Dallas', 'Texas', 'United States', 32.7767, -96.797, 'America/Chicago', ['tx', 'usa', 'us']],
  ['Fort Worth', 'Texas', 'United States', 32.7555, -97.3308, 'America/Chicago', ['tx', 'usa', 'us']],
  ['Austin', 'Texas', 'United States', 30.2672, -97.7431, 'America/Chicago', ['tx', 'usa', 'us']],
  ['El Paso', 'Texas', 'United States', 31.7619, -106.485, 'America/Denver', ['tx', 'usa', 'us']],
  ['San Francisco', 'California', 'United States', 37.7749, -122.4194, 'America/Los_Angeles', ['sf', 'bay area', 'ca', 'usa', 'us']],
  ['San Jose', 'California', 'United States', 37.3382, -121.8863, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Seattle', 'Washington', 'United States', 47.6062, -122.3321, 'America/Los_Angeles', ['wa', 'usa', 'us']],
  ['Tacoma', 'Washington', 'United States', 47.2529, -122.4443, 'America/Los_Angeles', ['wa', 'usa', 'us']],
  ['Spokane', 'Washington', 'United States', 47.6588, -117.426, 'America/Los_Angeles', ['wa', 'usa', 'us']],
  ['Olympia', 'Washington', 'United States', 47.0379, -122.9007, 'America/Los_Angeles', ['wa', 'usa', 'us']],
  ['Denver', 'Colorado', 'United States', 39.7392, -104.9903, 'America/Denver', ['co', 'usa', 'us']],
  ['Boulder', 'Colorado', 'United States', 40.015, -105.2705, 'America/Denver', ['co', 'usa', 'us']],
  ['Fort Collins', 'Colorado', 'United States', 40.5853, -105.0844, 'America/Denver', ['co', 'usa', 'us']],
  ['Colorado Springs', 'Colorado', 'United States', 38.8339, -104.8214, 'America/Denver', ['co', 'usa', 'us']],
  ['Aspen', 'Colorado', 'United States', 39.1911, -106.8175, 'America/Denver', ['co', 'usa', 'us']],
  ['Boston', 'Massachusetts', 'United States', 42.3601, -71.0589, 'America/New_York', ['ma', 'usa', 'us']],
  ['Cambridge', 'Massachusetts', 'United States', 42.3736, -71.1097, 'America/New_York', ['ma', 'usa', 'us']],
  ['Worcester', 'Massachusetts', 'United States', 42.2626, -71.8023, 'America/New_York', ['ma', 'usa', 'us']],
  ['Washington', 'District of Columbia', 'United States', 38.9072, -77.0369, 'America/New_York', ['dc', 'washington dc', 'usa', 'us']],
  ['Baltimore', 'Maryland', 'United States', 39.2904, -76.6122, 'America/New_York', ['md', 'usa', 'us']],
  ['Miami', 'Florida', 'United States', 25.7617, -80.1918, 'America/New_York', ['fl', 'usa', 'us']],
  ['Tampa', 'Florida', 'United States', 27.9506, -82.4572, 'America/New_York', ['fl', 'usa', 'us']],
  ['Orlando', 'Florida', 'United States', 28.5383, -81.3792, 'America/New_York', ['fl', 'usa', 'us']],
  ['Jacksonville', 'Florida', 'United States', 30.3322, -81.6557, 'America/New_York', ['fl', 'usa', 'us']],
  ['Tallahassee', 'Florida', 'United States', 30.4383, -84.2807, 'America/New_York', ['fl', 'usa', 'us']],
  ['Atlanta', 'Georgia', 'United States', 33.749, -84.388, 'America/New_York', ['ga', 'usa', 'us']],
  ['Savannah', 'Georgia', 'United States', 32.0809, -81.0912, 'America/New_York', ['ga', 'usa', 'us']],
  ['Portland', 'Oregon', 'United States', 45.5152, -122.6784, 'America/Los_Angeles', ['pdx', 'or', 'usa', 'us']],
  ['Eugene', 'Oregon', 'United States', 44.0521, -123.0868, 'America/Los_Angeles', ['or', 'usa', 'us']],
  ['Bend', 'Oregon', 'United States', 44.0582, -121.3153, 'America/Los_Angeles', ['or', 'usa', 'us']],
  ['Portland', 'Maine', 'United States', 43.6591, -70.2568, 'America/New_York', ['me', 'usa', 'us']],
  ['Minneapolis', 'Minnesota', 'United States', 44.9778, -93.265, 'America/Chicago', ['mn', 'usa', 'us']],
  ['Saint Paul', 'Minnesota', 'United States', 44.9537, -93.09, 'America/Chicago', ['st paul', 'mn', 'usa', 'us']],
  ['Detroit', 'Michigan', 'United States', 42.3314, -83.0458, 'America/Detroit', ['mi', 'usa', 'us']],
  ['Ann Arbor', 'Michigan', 'United States', 42.2808, -83.743, 'America/Detroit', ['mi', 'usa', 'us']],
  ['Grand Rapids', 'Michigan', 'United States', 42.9634, -85.6681, 'America/Detroit', ['mi', 'usa', 'us']],
  ['Nashville', 'Tennessee', 'United States', 36.1627, -86.7816, 'America/Chicago', ['tn', 'usa', 'us']],
  ['Memphis', 'Tennessee', 'United States', 35.1495, -90.049, 'America/Chicago', ['tn', 'usa', 'us']],
  ['Knoxville', 'Tennessee', 'United States', 35.9606, -83.9207, 'America/New_York', ['tn', 'usa', 'us']],
  ['New Orleans', 'Louisiana', 'United States', 29.9511, -90.0715, 'America/Chicago', ['nola', 'la', 'usa', 'us']],
  ['Baton Rouge', 'Louisiana', 'United States', 30.4515, -91.1871, 'America/Chicago', ['la', 'usa', 'us']],
  ['Las Vegas', 'Nevada', 'United States', 36.1699, -115.1398, 'America/Los_Angeles', ['nv', 'usa', 'us']],
  ['Reno', 'Nevada', 'United States', 39.5296, -119.8138, 'America/Los_Angeles', ['nv', 'usa', 'us']],
  ['Salt Lake City', 'Utah', 'United States', 40.7608, -111.891, 'America/Denver', ['slc', 'ut', 'usa', 'us']],
  ['Albuquerque', 'New Mexico', 'United States', 35.0844, -106.6504, 'America/Denver', ['abq', 'nm', 'usa', 'us']],
  ['Santa Fe', 'New Mexico', 'United States', 35.687, -105.9378, 'America/Denver', ['nm', 'usa', 'us']],
  ['Taos', 'New Mexico', 'United States', 36.4072, -105.5731, 'America/Denver', ['nm', 'usa', 'us']],
  ['Tucson', 'Arizona', 'United States', 32.2226, -110.9747, 'America/Phoenix', ['az', 'usa', 'us']],
  ['Sedona', 'Arizona', 'United States', 34.8697, -111.761, 'America/Phoenix', ['az', 'usa', 'us']],
  ['Flagstaff', 'Arizona', 'United States', 35.1983, -111.6513, 'America/Phoenix', ['az', 'usa', 'us']],
  ['Honolulu', 'Hawaii', 'United States', 21.3069, -157.8583, 'Pacific/Honolulu', ['hi', 'usa', 'us']],
  ['Anchorage', 'Alaska', 'United States', 61.2181, -149.9003, 'America/Anchorage', ['ak', 'usa', 'us']],
  ['Fairbanks', 'Alaska', 'United States', 64.8378, -147.7164, 'America/Anchorage', ['ak', 'usa', 'us']],
  ['Juneau', 'Alaska', 'United States', 58.3019, -134.4197, 'America/Juneau', ['ak', 'usa', 'us']],
  ['Pittsburgh', 'Pennsylvania', 'United States', 40.4406, -79.9959, 'America/New_York', ['pa', 'usa', 'us']],
  ['Cleveland', 'Ohio', 'United States', 41.4993, -81.6944, 'America/New_York', ['oh', 'usa', 'us']],
  ['Columbus', 'Ohio', 'United States', 39.9612, -82.9988, 'America/New_York', ['oh', 'usa', 'us']],
  ['Cincinnati', 'Ohio', 'United States', 39.1031, -84.512, 'America/New_York', ['oh', 'usa', 'us']],
  ['Indianapolis', 'Indiana', 'United States', 39.7684, -86.1581, 'America/Indiana/Indianapolis', ['in', 'usa', 'us']],
  ['Charlotte', 'North Carolina', 'United States', 35.2271, -80.8431, 'America/New_York', ['nc', 'usa', 'us']],
  ['Raleigh', 'North Carolina', 'United States', 35.7796, -78.6382, 'America/New_York', ['nc', 'usa', 'us']],
  ['Durham', 'North Carolina', 'United States', 35.994, -78.8986, 'America/New_York', ['nc', 'usa', 'us']],
  ['Asheville', 'North Carolina', 'United States', 35.5951, -82.5515, 'America/New_York', ['nc', 'usa', 'us']],
  ['Charleston', 'South Carolina', 'United States', 32.7765, -79.9311, 'America/New_York', ['sc', 'usa', 'us']],
  ['Columbia', 'South Carolina', 'United States', 34.0007, -81.0348, 'America/New_York', ['sc', 'usa', 'us']],
  ['Richmond', 'Virginia', 'United States', 37.5407, -77.436, 'America/New_York', ['va', 'usa', 'us']],
  ['Virginia Beach', 'Virginia', 'United States', 36.8529, -75.978, 'America/New_York', ['va', 'usa', 'us']],
  ['Charlottesville', 'Virginia', 'United States', 38.0293, -78.4767, 'America/New_York', ['va', 'usa', 'us']],
  ['St. Louis', 'Missouri', 'United States', 38.627, -90.1994, 'America/Chicago', ['saint louis', 'mo', 'usa', 'us']],
  ['Kansas City', 'Missouri', 'United States', 39.0997, -94.5786, 'America/Chicago', ['mo', 'ks', 'usa', 'us']],
  ['Milwaukee', 'Wisconsin', 'United States', 43.0389, -87.9065, 'America/Chicago', ['wi', 'usa', 'us']],
  ['Madison', 'Wisconsin', 'United States', 43.0731, -89.4012, 'America/Chicago', ['wi', 'usa', 'us']],
  ['Des Moines', 'Iowa', 'United States', 41.5868, -93.625, 'America/Chicago', ['ia', 'usa', 'us']],
  ['Omaha', 'Nebraska', 'United States', 41.2565, -95.9345, 'America/Chicago', ['ne', 'usa', 'us']],
  ['Wichita', 'Kansas', 'United States', 37.6872, -97.3301, 'America/Chicago', ['ks', 'usa', 'us']],
  ['Oklahoma City', 'Oklahoma', 'United States', 35.4676, -97.5164, 'America/Chicago', ['okc', 'ok', 'usa', 'us']],
  ['Tulsa', 'Oklahoma', 'United States', 36.154, -95.9928, 'America/Chicago', ['ok', 'usa', 'us']],
  ['Little Rock', 'Arkansas', 'United States', 34.7465, -92.2896, 'America/Chicago', ['ar', 'usa', 'us']],
  ['Louisville', 'Kentucky', 'United States', 38.2527, -85.7585, 'America/Kentucky/Louisville', ['ky', 'usa', 'us']],
  ['Lexington', 'Kentucky', 'United States', 38.0406, -84.5037, 'America/New_York', ['ky', 'usa', 'us']],
  ['Sacramento', 'California', 'United States', 38.5816, -121.4944, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Oakland', 'California', 'United States', 37.8044, -122.2712, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Berkeley', 'California', 'United States', 37.8715, -122.273, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Santa Cruz', 'California', 'United States', 36.9741, -122.0308, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Santa Barbara', 'California', 'United States', 34.4208, -119.6982, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Fresno', 'California', 'United States', 36.7378, -119.7871, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Long Beach', 'California', 'United States', 33.7701, -118.1937, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Pasadena', 'California', 'United States', 34.1478, -118.1445, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Palo Alto', 'California', 'United States', 37.4419, -122.143, 'America/Los_Angeles', ['ca', 'usa', 'us']],
  ['Burlington', 'Vermont', 'United States', 44.4759, -73.2121, 'America/New_York', ['vt', 'usa', 'us']],
  ['Providence', 'Rhode Island', 'United States', 41.824, -71.4128, 'America/New_York', ['ri', 'usa', 'us']],
  ['Hartford', 'Connecticut', 'United States', 41.7658, -72.6734, 'America/New_York', ['ct', 'usa', 'us']],
  ['New Haven', 'Connecticut', 'United States', 41.3083, -72.9279, 'America/New_York', ['ct', 'usa', 'us']],
  ['Newark', 'New Jersey', 'United States', 40.7357, -74.1724, 'America/New_York', ['nj', 'usa', 'us']],
  ['Jersey City', 'New Jersey', 'United States', 40.7178, -74.0431, 'America/New_York', ['nj', 'usa', 'us']],
  ['Princeton', 'New Jersey', 'United States', 40.3573, -74.6672, 'America/New_York', ['nj', 'usa', 'us']],
  ['Buffalo', 'New York', 'United States', 42.8864, -78.8784, 'America/New_York', ['ny', 'usa', 'us']],
  ['Rochester', 'New York', 'United States', 43.1566, -77.6088, 'America/New_York', ['ny', 'usa', 'us']],
  ['Albany', 'New York', 'United States', 42.6526, -73.7562, 'America/New_York', ['ny', 'usa', 'us']],
  ['Ithaca', 'New York', 'United States', 42.444, -76.5019, 'America/New_York', ['ny', 'usa', 'us']],
  ['Syracuse', 'New York', 'United States', 43.0481, -76.1474, 'America/New_York', ['ny', 'usa', 'us']],
  ['Boise', 'Idaho', 'United States', 43.615, -116.2023, 'America/Boise', ['id', 'usa', 'us']],
  ['Bozeman', 'Montana', 'United States', 45.677, -111.0429, 'America/Denver', ['mt', 'usa', 'us']],
  ['Missoula', 'Montana', 'United States', 46.8721, -113.994, 'America/Denver', ['mt', 'usa', 'us']],
  ['Billings', 'Montana', 'United States', 45.7833, -108.5007, 'America/Denver', ['mt', 'usa', 'us']],
  ['Cheyenne', 'Wyoming', 'United States', 41.14, -104.8202, 'America/Denver', ['wy', 'usa', 'us']],
  ['Jackson', 'Wyoming', 'United States', 43.4799, -110.7624, 'America/Denver', ['jackson hole', 'wy', 'usa', 'us']],
  ['Fargo', 'North Dakota', 'United States', 46.8772, -96.7898, 'America/Chicago', ['nd', 'usa', 'us']],
  ['Sioux Falls', 'South Dakota', 'United States', 43.5446, -96.7311, 'America/Chicago', ['sd', 'usa', 'us']],
  ['Springfield', 'Illinois', 'United States', 39.7817, -89.6501, 'America/Chicago', ['il', 'usa', 'us']],
  ['Springfield', 'Massachusetts', 'United States', 42.1015, -72.5898, 'America/New_York', ['ma', 'usa', 'us']],
  ['Springfield', 'Missouri', 'United States', 37.209, -93.2923, 'America/Chicago', ['mo', 'usa', 'us']],
  ['San Juan', 'Puerto Rico', 'United States', 18.4655, -66.1057, 'America/Puerto_Rico', ['pr', 'usa', 'us']],

  // Canada, Mexico, Central America & Caribbean
  ['Toronto', 'Ontario', 'Canada', 43.6532, -79.3832, 'America/Toronto', ['on', 'ca']],
  ['Montreal', 'Quebec', 'Canada', 45.5017, -73.5673, 'America/Toronto', ['montréal', 'qc', 'ca']],
  ['Vancouver', 'British Columbia', 'Canada', 49.2827, -123.1207, 'America/Vancouver', ['bc', 'ca']],
  ['Calgary', 'Alberta', 'Canada', 51.0447, -114.0719, 'America/Edmonton', ['ab', 'ca']],
  ['Edmonton', 'Alberta', 'Canada', 53.5461, -113.4938, 'America/Edmonton', ['ab', 'ca']],
  ['Ottawa', 'Ontario', 'Canada', 45.4215, -75.6972, 'America/Toronto', ['on', 'ca']],
  ['Winnipeg', 'Manitoba', 'Canada', 49.8951, -97.1384, 'America/Winnipeg', ['mb', 'ca']],
  ['Quebec City', 'Quebec', 'Canada', 46.8139, -71.208, 'America/Toronto', ['québec', 'qc', 'ca']],
  ['Hamilton', 'Ontario', 'Canada', 43.2557, -79.8711, 'America/Toronto', ['on', 'ca']],
  ['Kitchener', 'Ontario', 'Canada', 43.4516, -80.4925, 'America/Toronto', ['waterloo', 'on', 'ca']],
  ['Victoria', 'British Columbia', 'Canada', 48.4284, -123.3656, 'America/Vancouver', ['bc', 'ca']],
  ['Halifax', 'Nova Scotia', 'Canada', 44.6488, -63.5752, 'America/Halifax', ['ns', 'ca']],
  ['Saskatoon', 'Saskatchewan', 'Canada', 52.1579, -106.6702, 'America/Regina', ['sk', 'ca']],
  ['Regina', 'Saskatchewan', 'Canada', 50.4452, -104.6189, 'America/Regina', ['sk', 'ca']],
  ['Kelowna', 'British Columbia', 'Canada', 49.888, -119.496, 'America/Vancouver', ['bc', 'ca']],
  ['St. Johns', 'Newfoundland', 'Canada', 47.5615, -52.7126, 'America/St_Johns', ["st. john's", 'nl', 'ca']],
  ['Whitehorse', 'Yukon', 'Canada', 60.7212, -135.0568, 'America/Whitehorse', ['yt', 'ca']],
  ['Yellowknife', 'Northwest Territories', 'Canada', 62.454, -114.3718, 'America/Yellowknife', ['nt', 'ca']],
  ['Mexico City', 'CDMX', 'Mexico', 19.4326, -99.1332, 'America/Mexico_City', ['ciudad de mexico', 'df', 'mx']],
  ['Guadalajara', 'Jalisco', 'Mexico', 20.6597, -103.3496, 'America/Mexico_City', ['mx']],
  ['Monterrey', 'Nuevo Leon', 'Mexico', 25.6866, -100.3161, 'America/Monterrey', ['mx']],
  ['Puebla', 'Puebla', 'Mexico', 19.0414, -98.2063, 'America/Mexico_City', ['mx']],
  ['Tijuana', 'Baja California', 'Mexico', 32.5149, -117.0382, 'America/Tijuana', ['mx']],
  ['Cancun', 'Quintana Roo', 'Mexico', 21.1619, -86.8515, 'America/Cancun', ['cancún', 'mx']],
  ['Merida', 'Yucatan', 'Mexico', 20.9674, -89.5926, 'America/Merida', ['mérida', 'mx']],
  ['Oaxaca', 'Oaxaca', 'Mexico', 17.0732, -96.7266, 'America/Mexico_City', ['mx']],
  ['San Jose', 'San Jose', 'Costa Rica', 9.9281, -84.0907, 'America/Costa_Rica', ['cr']],
  ['Guatemala City', 'Guatemala', 'Guatemala', 14.6349, -90.5069, 'America/Guatemala', ['gt']],
  ['San Salvador', 'San Salvador', 'El Salvador', 13.6929, -89.2182, 'America/El_Salvador', ['sv']],
  ['Tegucigalpa', 'Francisco Morazan', 'Honduras', 14.0723, -87.1921, 'America/Tegucigalpa', ['hn']],
  ['Managua', 'Managua', 'Nicaragua', 12.115, -86.2362, 'America/Managua', ['ni']],
  ['Panama City', 'Panama', 'Panama', 8.9824, -79.5199, 'America/Panama', ['pa']],
  ['Havana', 'La Habana', 'Cuba', 23.1136, -82.3666, 'America/Havana', ['cu']],
  ['Santo Domingo', 'Distrito Nacional', 'Dominican Republic', 18.4861, -69.9312, 'America/Santo_Domingo', ['do']],
  ['Kingston', 'Kingston', 'Jamaica', 17.9712, -76.7936, 'America/Jamaica', ['jm']],
  ['Port of Spain', 'Trinidad', 'Trinidad and Tobago', 10.6596, -61.5086, 'America/Port_of_Spain', ['tt']],
  ['Nassau', 'New Providence', 'Bahamas', 25.0443, -77.3504, 'America/Nassau', ['bs']],

  // South America
  ['Sao Paulo', 'Sao Paulo', 'Brazil', -23.5505, -46.6333, 'America/Sao_Paulo', ['são paulo', 'sp', 'br']],
  ['Rio de Janeiro', 'Rio de Janeiro', 'Brazil', -22.9068, -43.1729, 'America/Sao_Paulo', ['rio', 'rj', 'br']],
  ['Brasilia', 'Distrito Federal', 'Brazil', -15.7975, -47.8919, 'America/Sao_Paulo', ['brasília', 'br']],
  ['Belo Horizonte', 'Minas Gerais', 'Brazil', -19.9167, -43.9345, 'America/Sao_Paulo', ['mg', 'br']],
  ['Salvador', 'Bahia', 'Brazil', -12.9714, -38.5014, 'America/Bahia', ['ba', 'br']],
  ['Curitiba', 'Parana', 'Brazil', -25.4284, -49.2733, 'America/Sao_Paulo', ['pr', 'br']],
  ['Porto Alegre', 'Rio Grande do Sul', 'Brazil', -30.0346, -51.2177, 'America/Sao_Paulo', ['rs', 'br']],
  ['Recife', 'Pernambuco', 'Brazil', -8.0476, -34.877, 'America/Recife', ['pe', 'br']],
  ['Fortaleza', 'Ceara', 'Brazil', -3.7172, -38.5433, 'America/Fortaleza', ['ce', 'br']],
  ['Manaus', 'Amazonas', 'Brazil', -3.119, -60.0217, 'America/Manaus', ['am', 'br']],
  ['Buenos Aires', 'Buenos Aires', 'Argentina', -34.6037, -58.3816, 'America/Argentina/Buenos_Aires', ['ar']],
  ['Cordoba', 'Cordoba', 'Argentina', -31.4201, -64.1888, 'America/Argentina/Cordoba', ['córdoba', 'ar']],
  ['Rosario', 'Santa Fe', 'Argentina', -32.9442, -60.6505, 'America/Argentina/Cordoba', ['ar']],
  ['Mendoza', 'Mendoza', 'Argentina', -32.8895, -68.8458, 'America/Argentina/Mendoza', ['ar']],
  ['Ushuaia', 'Tierra del Fuego', 'Argentina', -54.8019, -68.303, 'America/Argentina/Ushuaia', ['ar']],
  ['Santiago', 'Region Metropolitana', 'Chile', -33.4489, -70.6693, 'America/Santiago', ['cl']],
  ['Valparaiso', 'Valparaiso', 'Chile', -33.0472, -71.6127, 'America/Santiago', ['valparaíso', 'cl']],
  ['Bogota', 'Cundinamarca', 'Colombia', 4.711, -74.0721, 'America/Bogota', ['bogotá', 'co']],
  ['Medellin', 'Antioquia', 'Colombia', 6.2476, -75.5658, 'America/Bogota', ['medellín', 'co']],
  ['Cali', 'Valle del Cauca', 'Colombia', 3.4516, -76.532, 'America/Bogota', ['co']],
  ['Cartagena', 'Bolivar', 'Colombia', 10.391, -75.4794, 'America/Bogota', ['co']],
  ['Lima', 'Lima', 'Peru', -12.0464, -77.0428, 'America/Lima', ['pe']],
  ['Cusco', 'Cusco', 'Peru', -13.532, -71.9675, 'America/Lima', ['cuzco', 'pe']],
  ['Quito', 'Pichincha', 'Ecuador', -0.1807, -78.4678, 'America/Guayaquil', ['ec']],
  ['Guayaquil', 'Guayas', 'Ecuador', -2.1894, -79.8891, 'America/Guayaquil', ['ec']],
  ['Caracas', 'Capital District', 'Venezuela', 10.4806, -66.9036, 'America/Caracas', ['ve']],
  ['Montevideo', 'Montevideo', 'Uruguay', -34.9011, -56.1645, 'America/Montevideo', ['uy']],
  ['Asuncion', 'Asuncion', 'Paraguay', -25.2637, -57.5759, 'America/Asuncion', ['asunción', 'py']],
  ['La Paz', 'La Paz', 'Bolivia', -16.4897, -68.1193, 'America/La_Paz', ['bo']],

  // Europe
  ['London', 'England', 'United Kingdom', 51.5074, -0.1278, 'Europe/London', ['uk', 'gb', 'britain']],
  ['Manchester', 'England', 'United Kingdom', 53.4808, -2.2426, 'Europe/London', ['uk', 'gb']],
  ['Birmingham', 'England', 'United Kingdom', 52.4862, -1.8904, 'Europe/London', ['uk', 'gb']],
  ['Edinburgh', 'Scotland', 'United Kingdom', 55.9533, -3.1883, 'Europe/London', ['uk', 'gb']],
  ['Glasgow', 'Scotland', 'United Kingdom', 55.8642, -4.2518, 'Europe/London', ['uk', 'gb']],
  ['Aberdeen', 'Scotland', 'United Kingdom', 57.1497, -2.0943, 'Europe/London', ['uk', 'gb']],
  ['Bristol', 'England', 'United Kingdom', 51.4545, -2.5879, 'Europe/London', ['uk', 'gb']],
  ['Leeds', 'England', 'United Kingdom', 53.8008, -1.5491, 'Europe/London', ['uk', 'gb']],
  ['Liverpool', 'England', 'United Kingdom', 53.4084, -2.9916, 'Europe/London', ['uk', 'gb']],
  ['Sheffield', 'England', 'United Kingdom', 53.3811, -1.4701, 'Europe/London', ['uk', 'gb']],
  ['Newcastle', 'England', 'United Kingdom', 54.9783, -1.6178, 'Europe/London', ['uk', 'gb']],
  ['Oxford', 'England', 'United Kingdom', 51.752, -1.2577, 'Europe/London', ['uk', 'gb']],
  ['Cambridge', 'England', 'United Kingdom', 52.2053, 0.1218, 'Europe/London', ['uk', 'gb']],
  ['Brighton', 'England', 'United Kingdom', 50.8225, -0.1372, 'Europe/London', ['uk', 'gb']],
  ['Cardiff', 'Wales', 'United Kingdom', 51.4816, -3.1791, 'Europe/London', ['uk', 'gb']],
  ['Belfast', 'Northern Ireland', 'United Kingdom', 54.5973, -5.9301, 'Europe/London', ['uk', 'gb']],
  ['Dublin', 'Leinster', 'Ireland', 53.3498, -6.2603, 'Europe/Dublin', ['ie']],
  ['Cork', 'Munster', 'Ireland', 51.8985, -8.4756, 'Europe/Dublin', ['ie']],
  ['Galway', 'Connacht', 'Ireland', 53.2707, -9.0568, 'Europe/Dublin', ['ie']],
  ['Paris', 'Ile-de-France', 'France', 48.8566, 2.3522, 'Europe/Paris', ['fr']],
  ['Lyon', 'Auvergne-Rhone-Alpes', 'France', 45.764, 4.8357, 'Europe/Paris', ['fr']],
  ['Marseille', 'Provence', 'France', 43.2965, 5.3698, 'Europe/Paris', ['fr']],
  ['Toulouse', 'Occitanie', 'France', 43.6047, 1.4442, 'Europe/Paris', ['fr']],
  ['Nice', 'Provence', 'France', 43.7102, 7.262, 'Europe/Paris', ['fr']],
  ['Nantes', 'Pays de la Loire', 'France', 47.2184, -1.5536, 'Europe/Paris', ['fr']],
  ['Bordeaux', 'Nouvelle-Aquitaine', 'France', 44.8378, -0.5792, 'Europe/Paris', ['fr']],
  ['Strasbourg', 'Grand Est', 'France', 48.5734, 7.7521, 'Europe/Paris', ['fr']],
  ['Lille', 'Hauts-de-France', 'France', 50.6292, 3.0573, 'Europe/Paris', ['fr']],
  ['Berlin', 'Berlin', 'Germany', 52.52, 13.405, 'Europe/Berlin', ['de']],
  ['Munich', 'Bavaria', 'Germany', 48.1351, 11.582, 'Europe/Berlin', ['münchen', 'de']],
  ['Hamburg', 'Hamburg', 'Germany', 53.5511, 9.9937, 'Europe/Berlin', ['de']],
  ['Frankfurt', 'Hesse', 'Germany', 50.1109, 8.6821, 'Europe/Berlin', ['de']],
  ['Cologne', 'North Rhine-Westphalia', 'Germany', 50.9375, 6.9603, 'Europe/Berlin', ['köln', 'koln', 'de']],
  ['Stuttgart', 'Baden-Wurttemberg', 'Germany', 48.7758, 9.1829, 'Europe/Berlin', ['de']],
  ['Dusseldorf', 'North Rhine-Westphalia', 'Germany', 51.2277, 6.7735, 'Europe/Berlin', ['düsseldorf', 'de']],
  ['Leipzig', 'Saxony', 'Germany', 51.3397, 12.3731, 'Europe/Berlin', ['de']],
  ['Dresden', 'Saxony', 'Germany', 51.0504, 13.7373, 'Europe/Berlin', ['de']],
  ['Nuremberg', 'Bavaria', 'Germany', 49.4521, 11.0767, 'Europe/Berlin', ['nürnberg', 'de']],
  ['Amsterdam', 'North Holland', 'Netherlands', 52.3676, 4.9041, 'Europe/Amsterdam', ['nl', 'holland']],
  ['Rotterdam', 'South Holland', 'Netherlands', 51.9244, 4.4777, 'Europe/Amsterdam', ['nl']],
  ['The Hague', 'South Holland', 'Netherlands', 52.0705, 4.3007, 'Europe/Amsterdam', ['den haag', 'nl']],
  ['Utrecht', 'Utrecht', 'Netherlands', 52.0907, 5.1214, 'Europe/Amsterdam', ['nl']],
  ['Brussels', 'Brussels', 'Belgium', 50.8503, 4.3517, 'Europe/Brussels', ['bruxelles', 'be']],
  ['Antwerp', 'Flanders', 'Belgium', 51.2194, 4.4025, 'Europe/Brussels', ['antwerpen', 'be']],
  ['Ghent', 'Flanders', 'Belgium', 51.0543, 3.7174, 'Europe/Brussels', ['gent', 'be']],
  ['Luxembourg', 'Luxembourg', 'Luxembourg', 49.6116, 6.1319, 'Europe/Luxembourg', ['lu']],
  ['Zurich', 'Zurich', 'Switzerland', 47.3769, 8.5417, 'Europe/Zurich', ['zürich', 'ch']],
  ['Geneva', 'Geneva', 'Switzerland', 46.2044, 6.1432, 'Europe/Zurich', ['genève', 'ch']],
  ['Basel', 'Basel-Stadt', 'Switzerland', 47.5596, 7.5886, 'Europe/Zurich', ['ch']],
  ['Bern', 'Bern', 'Switzerland', 46.948, 7.4474, 'Europe/Zurich', ['ch']],
  ['Lausanne', 'Vaud', 'Switzerland', 46.5197, 6.6323, 'Europe/Zurich', ['ch']],
  ['Madrid', 'Community of Madrid', 'Spain', 40.4168, -3.7038, 'Europe/Madrid', ['es']],
  ['Barcelona', 'Catalonia', 'Spain', 41.3874, 2.1686, 'Europe/Madrid', ['es']],
  ['Valencia', 'Valencian Community', 'Spain', 39.4699, -0.3763, 'Europe/Madrid', ['es']],
  ['Seville', 'Andalusia', 'Spain', 37.3891, -5.9845, 'Europe/Madrid', ['sevilla', 'es']],
  ['Bilbao', 'Basque Country', 'Spain', 43.263, -2.935, 'Europe/Madrid', ['es']],
  ['Malaga', 'Andalusia', 'Spain', 36.7213, -4.4214, 'Europe/Madrid', ['málaga', 'es']],
  ['Palma', 'Balearic Islands', 'Spain', 39.5696, 2.6502, 'Europe/Madrid', ['mallorca', 'es']],
  ['Las Palmas', 'Canary Islands', 'Spain', 28.1235, -15.4363, 'Atlantic/Canary', ['gran canaria', 'es']],
  ['Lisbon', 'Lisbon', 'Portugal', 38.7223, -9.1393, 'Europe/Lisbon', ['lisboa', 'pt']],
  ['Porto', 'Porto', 'Portugal', 41.1579, -8.6291, 'Europe/Lisbon', ['pt']],
  ['Rome', 'Lazio', 'Italy', 41.9028, 12.4964, 'Europe/Rome', ['roma', 'it']],
  ['Milan', 'Lombardy', 'Italy', 45.4642, 9.19, 'Europe/Rome', ['milano', 'it']],
  ['Florence', 'Tuscany', 'Italy', 43.7696, 11.2558, 'Europe/Rome', ['firenze', 'it']],
  ['Naples', 'Campania', 'Italy', 40.8518, 14.2681, 'Europe/Rome', ['napoli', 'it']],
  ['Turin', 'Piedmont', 'Italy', 45.0703, 7.6869, 'Europe/Rome', ['torino', 'it']],
  ['Venice', 'Veneto', 'Italy', 45.4408, 12.3155, 'Europe/Rome', ['venezia', 'it']],
  ['Bologna', 'Emilia-Romagna', 'Italy', 44.4949, 11.3426, 'Europe/Rome', ['it']],
  ['Palermo', 'Sicily', 'Italy', 38.1157, 13.3615, 'Europe/Rome', ['it']],
  ['Vienna', 'Vienna', 'Austria', 48.2082, 16.3738, 'Europe/Vienna', ['wien', 'at']],
  ['Graz', 'Styria', 'Austria', 47.0707, 15.4395, 'Europe/Vienna', ['at']],
  ['Salzburg', 'Salzburg', 'Austria', 47.8095, 13.055, 'Europe/Vienna', ['at']],
  ['Prague', 'Prague', 'Czechia', 50.0755, 14.4378, 'Europe/Prague', ['praha', 'czech republic', 'cz']],
  ['Brno', 'South Moravia', 'Czechia', 49.1951, 16.6068, 'Europe/Prague', ['czech republic', 'cz']],
  ['Bratislava', 'Bratislava', 'Slovakia', 48.1486, 17.1077, 'Europe/Bratislava', ['sk']],
  ['Warsaw', 'Masovia', 'Poland', 52.2297, 21.0122, 'Europe/Warsaw', ['warszawa', 'pl']],
  ['Krakow', 'Lesser Poland', 'Poland', 50.0647, 19.945, 'Europe/Warsaw', ['kraków', 'pl']],
  ['Gdansk', 'Pomerania', 'Poland', 54.352, 18.6466, 'Europe/Warsaw', ['gdańsk', 'pl']],
  ['Wroclaw', 'Lower Silesia', 'Poland', 51.1079, 17.0385, 'Europe/Warsaw', ['wrocław', 'pl']],
  ['Budapest', 'Budapest', 'Hungary', 47.4979, 19.0402, 'Europe/Budapest', ['hu']],
  ['Stockholm', 'Stockholm', 'Sweden', 59.3293, 18.0686, 'Europe/Stockholm', ['se']],
  ['Gothenburg', 'Vastra Gotaland', 'Sweden', 57.7089, 11.9746, 'Europe/Stockholm', ['göteborg', 'se']],
  ['Malmo', 'Skane', 'Sweden', 55.605, 13.0038, 'Europe/Stockholm', ['malmö', 'se']],
  ['Oslo', 'Oslo', 'Norway', 59.9139, 10.7522, 'Europe/Oslo', ['no']],
  ['Bergen', 'Vestland', 'Norway', 60.3913, 5.3221, 'Europe/Oslo', ['no']],
  ['Trondheim', 'Trondelag', 'Norway', 63.4305, 10.3951, 'Europe/Oslo', ['no']],
  ['Tromso', 'Troms', 'Norway', 69.6492, 18.9553, 'Europe/Oslo', ['tromsø', 'no']],
  ['Copenhagen', 'Capital Region', 'Denmark', 55.6761, 12.5683, 'Europe/Copenhagen', ['københavn', 'dk']],
  ['Aarhus', 'Central Jutland', 'Denmark', 56.1629, 10.2039, 'Europe/Copenhagen', ['dk']],
  ['Helsinki', 'Uusimaa', 'Finland', 60.1699, 24.9384, 'Europe/Helsinki', ['fi']],
  ['Tampere', 'Pirkanmaa', 'Finland', 61.4978, 23.761, 'Europe/Helsinki', ['fi']],
  ['Reykjavik', 'Capital Region', 'Iceland', 64.1466, -21.9426, 'Atlantic/Reykjavik', ['reykjavík', 'is']],
  ['Tallinn', 'Harju', 'Estonia', 59.437, 24.7536, 'Europe/Tallinn', ['ee']],
  ['Riga', 'Riga', 'Latvia', 56.9496, 24.1052, 'Europe/Riga', ['lv']],
  ['Vilnius', 'Vilnius', 'Lithuania', 54.6872, 25.2797, 'Europe/Vilnius', ['lt']],
  ['Athens', 'Attica', 'Greece', 37.9838, 23.7275, 'Europe/Athens', ['gr']],
  ['Thessaloniki', 'Central Macedonia', 'Greece', 40.6401, 22.9444, 'Europe/Athens', ['gr']],
  ['Nicosia', 'Nicosia', 'Cyprus', 35.1856, 33.3823, 'Asia/Nicosia', ['cy']],
  ['Valletta', 'Malta', 'Malta', 35.8989, 14.5146, 'Europe/Malta', ['mt']],
  ['Istanbul', 'Istanbul', 'Turkey', 41.0082, 28.9784, 'Europe/Istanbul', ['tr', 'türkiye']],
  ['Ankara', 'Ankara', 'Turkey', 39.9334, 32.8597, 'Europe/Istanbul', ['tr', 'türkiye']],
  ['Izmir', 'Izmir', 'Turkey', 38.4237, 27.1428, 'Europe/Istanbul', ['izmir', 'tr', 'türkiye']],
  ['Bucharest', 'Bucharest', 'Romania', 44.4268, 26.1025, 'Europe/Bucharest', ['ro']],
  ['Cluj-Napoca', 'Cluj', 'Romania', 46.7712, 23.6236, 'Europe/Bucharest', ['cluj', 'ro']],
  ['Sofia', 'Sofia', 'Bulgaria', 42.6977, 23.3219, 'Europe/Sofia', ['bg']],
  ['Belgrade', 'Belgrade', 'Serbia', 44.7866, 20.4489, 'Europe/Belgrade', ['beograd', 'rs']],
  ['Zagreb', 'Zagreb', 'Croatia', 45.815, 15.9819, 'Europe/Zagreb', ['hr']],
  ['Split', 'Split-Dalmatia', 'Croatia', 43.5081, 16.4402, 'Europe/Zagreb', ['hr']],
  ['Ljubljana', 'Central Slovenia', 'Slovenia', 46.0569, 14.5058, 'Europe/Ljubljana', ['si']],
  ['Sarajevo', 'Sarajevo', 'Bosnia and Herzegovina', 43.8563, 18.4131, 'Europe/Sarajevo', ['ba']],
  ['Skopje', 'Skopje', 'North Macedonia', 41.9973, 21.428, 'Europe/Skopje', ['mk']],
  ['Tirana', 'Tirana', 'Albania', 41.3275, 19.8187, 'Europe/Tirane', ['al']],
  ['Kyiv', 'Kyiv', 'Ukraine', 50.4501, 30.5234, 'Europe/Kyiv', ['kiev', 'ua']],
  ['Lviv', 'Lviv', 'Ukraine', 49.8397, 24.0297, 'Europe/Kyiv', ['ua']],
  ['Odesa', 'Odesa', 'Ukraine', 46.4825, 30.7233, 'Europe/Kyiv', ['odessa', 'ua']],
  ['Minsk', 'Minsk', 'Belarus', 53.9006, 27.559, 'Europe/Minsk', ['by']],
  ['Moscow', 'Moscow', 'Russia', 55.7558, 37.6173, 'Europe/Moscow', ['ru']],
  ['Saint Petersburg', 'Saint Petersburg', 'Russia', 59.9343, 30.3351, 'Europe/Moscow', ['st petersburg', 'ru']],
  ['Novosibirsk', 'Novosibirsk', 'Russia', 55.0084, 82.9357, 'Asia/Novosibirsk', ['ru']],
  ['Yekaterinburg', 'Sverdlovsk', 'Russia', 56.8389, 60.6057, 'Asia/Yekaterinburg', ['ru']],
  ['Vladivostok', 'Primorsky', 'Russia', 43.1155, 131.8855, 'Asia/Vladivostok', ['ru']],
  ['Tbilisi', 'Tbilisi', 'Georgia', 41.7151, 44.8271, 'Asia/Tbilisi', ['ge']],
  ['Yerevan', 'Yerevan', 'Armenia', 40.1792, 44.4991, 'Asia/Yerevan', ['am']],
  ['Baku', 'Baku', 'Azerbaijan', 40.4093, 49.8671, 'Asia/Baku', ['az']],

  // Asia
  ['Tokyo', 'Tokyo', 'Japan', 35.6762, 139.6503, 'Asia/Tokyo', ['jp']],
  ['Yokohama', 'Kanagawa', 'Japan', 35.4437, 139.638, 'Asia/Tokyo', ['jp']],
  ['Osaka', 'Osaka', 'Japan', 34.6937, 135.5023, 'Asia/Tokyo', ['jp']],
  ['Kyoto', 'Kyoto', 'Japan', 35.0116, 135.7681, 'Asia/Tokyo', ['jp']],
  ['Nagoya', 'Aichi', 'Japan', 35.1815, 136.9066, 'Asia/Tokyo', ['jp']],
  ['Sapporo', 'Hokkaido', 'Japan', 43.0618, 141.3545, 'Asia/Tokyo', ['jp']],
  ['Fukuoka', 'Fukuoka', 'Japan', 33.5902, 130.4017, 'Asia/Tokyo', ['jp']],
  ['Hiroshima', 'Hiroshima', 'Japan', 34.3853, 132.4553, 'Asia/Tokyo', ['jp']],
  ['Naha', 'Okinawa', 'Japan', 26.2124, 127.6809, 'Asia/Tokyo', ['okinawa', 'jp']],
  ['Seoul', 'Seoul', 'South Korea', 37.5665, 126.978, 'Asia/Seoul', ['kr', 'korea']],
  ['Busan', 'Busan', 'South Korea', 35.1796, 129.0756, 'Asia/Seoul', ['kr']],
  ['Incheon', 'Incheon', 'South Korea', 37.4563, 126.7052, 'Asia/Seoul', ['kr']],
  ['Daegu', 'Daegu', 'South Korea', 35.8714, 128.6014, 'Asia/Seoul', ['kr']],
  ['Beijing', 'Beijing', 'China', 39.9042, 116.4074, 'Asia/Shanghai', ['peking', 'cn']],
  ['Shanghai', 'Shanghai', 'China', 31.2304, 121.4737, 'Asia/Shanghai', ['cn']],
  ['Guangzhou', 'Guangdong', 'China', 23.1291, 113.2644, 'Asia/Shanghai', ['canton', 'cn']],
  ['Shenzhen', 'Guangdong', 'China', 22.5431, 114.0579, 'Asia/Shanghai', ['cn']],
  ['Chengdu', 'Sichuan', 'China', 30.5728, 104.0668, 'Asia/Shanghai', ['cn']],
  ['Chongqing', 'Chongqing', 'China', 29.563, 106.5516, 'Asia/Shanghai', ['cn']],
  ['Wuhan', 'Hubei', 'China', 30.5928, 114.3055, 'Asia/Shanghai', ['cn']],
  ['Hangzhou', 'Zhejiang', 'China', 30.2741, 120.1551, 'Asia/Shanghai', ['cn']],
  ['Nanjing', 'Jiangsu', 'China', 32.0603, 118.7969, 'Asia/Shanghai', ['cn']],
  ['Xian', 'Shaanxi', 'China', 34.3416, 108.9398, 'Asia/Shanghai', ["xi'an", 'cn']],
  ['Tianjin', 'Tianjin', 'China', 39.3434, 117.3616, 'Asia/Shanghai', ['cn']],
  ['Suzhou', 'Jiangsu', 'China', 31.2989, 120.5853, 'Asia/Shanghai', ['cn']],
  ['Harbin', 'Heilongjiang', 'China', 45.8038, 126.5349, 'Asia/Shanghai', ['cn']],
  ['Urumqi', 'Xinjiang', 'China', 43.8256, 87.6168, 'Asia/Urumqi', ['ürümqi', 'cn']],
  ['Hong Kong', 'Hong Kong', 'China', 22.3193, 114.1694, 'Asia/Hong_Kong', ['hk']],
  ['Macau', 'Macau', 'China', 22.1987, 113.5439, 'Asia/Macau', ['mo']],
  ['Taipei', 'Taipei', 'Taiwan', 25.033, 121.5654, 'Asia/Taipei', ['tw']],
  ['Kaohsiung', 'Kaohsiung', 'Taiwan', 22.6273, 120.3014, 'Asia/Taipei', ['tw']],
  ['Taichung', 'Taichung', 'Taiwan', 24.1477, 120.6736, 'Asia/Taipei', ['tw']],
  ['Singapore', 'Singapore', 'Singapore', 1.3521, 103.8198, 'Asia/Singapore', ['sg']],
  ['Bangkok', 'Bangkok', 'Thailand', 13.7563, 100.5018, 'Asia/Bangkok', ['th']],
  ['Chiang Mai', 'Chiang Mai', 'Thailand', 18.7883, 98.9853, 'Asia/Bangkok', ['th']],
  ['Phuket', 'Phuket', 'Thailand', 7.8804, 98.3923, 'Asia/Bangkok', ['th']],
  ['Ho Chi Minh City', 'Ho Chi Minh', 'Vietnam', 10.8231, 106.6297, 'Asia/Ho_Chi_Minh', ['saigon', 'hcmc', 'vn']],
  ['Hanoi', 'Hanoi', 'Vietnam', 21.0278, 105.8342, 'Asia/Ho_Chi_Minh', ['vn']],
  ['Da Nang', 'Da Nang', 'Vietnam', 16.0544, 108.2022, 'Asia/Ho_Chi_Minh', ['vn']],
  ['Phnom Penh', 'Phnom Penh', 'Cambodia', 11.5564, 104.9282, 'Asia/Phnom_Penh', ['kh']],
  ['Vientiane', 'Vientiane', 'Laos', 17.9757, 102.6331, 'Asia/Vientiane', ['la']],
  ['Yangon', 'Yangon', 'Myanmar', 16.8661, 96.1951, 'Asia/Yangon', ['rangoon', 'mm']],
  ['Manila', 'Metro Manila', 'Philippines', 14.5995, 120.9842, 'Asia/Manila', ['ph']],
  ['Cebu', 'Central Visayas', 'Philippines', 10.3157, 123.8854, 'Asia/Manila', ['ph']],
  ['Davao', 'Davao Region', 'Philippines', 7.1907, 125.4553, 'Asia/Manila', ['ph']],
  ['Jakarta', 'Jakarta', 'Indonesia', -6.2088, 106.8456, 'Asia/Jakarta', ['id']],
  ['Surabaya', 'East Java', 'Indonesia', -7.2575, 112.7521, 'Asia/Jakarta', ['id']],
  ['Bandung', 'West Java', 'Indonesia', -6.9175, 107.6191, 'Asia/Jakarta', ['id']],
  ['Yogyakarta', 'Yogyakarta', 'Indonesia', -7.7956, 110.3695, 'Asia/Jakarta', ['id']],
  ['Bali', 'Bali', 'Indonesia', -8.4095, 115.1889, 'Asia/Makassar', ['denpasar', 'ubud', 'id']],
  ['Kuala Lumpur', 'Kuala Lumpur', 'Malaysia', 3.139, 101.6869, 'Asia/Kuala_Lumpur', ['kl', 'my']],
  ['George Town', 'Penang', 'Malaysia', 5.4141, 100.3288, 'Asia/Kuala_Lumpur', ['penang', 'my']],
  ['Mumbai', 'Maharashtra', 'India', 19.076, 72.8777, 'Asia/Kolkata', ['bombay', 'in']],
  ['Delhi', 'Delhi', 'India', 28.6139, 77.209, 'Asia/Kolkata', ['new delhi', 'in']],
  ['Bengaluru', 'Karnataka', 'India', 12.9716, 77.5946, 'Asia/Kolkata', ['bangalore', 'in']],
  ['Kolkata', 'West Bengal', 'India', 22.5726, 88.3639, 'Asia/Kolkata', ['calcutta', 'in']],
  ['Chennai', 'Tamil Nadu', 'India', 13.0827, 80.2707, 'Asia/Kolkata', ['madras', 'in']],
  ['Hyderabad', 'Telangana', 'India', 17.385, 78.4867, 'Asia/Kolkata', ['in']],
  ['Pune', 'Maharashtra', 'India', 18.5204, 73.8567, 'Asia/Kolkata', ['in']],
  ['Ahmedabad', 'Gujarat', 'India', 23.0225, 72.5714, 'Asia/Kolkata', ['in']],
  ['Jaipur', 'Rajasthan', 'India', 26.9124, 75.7873, 'Asia/Kolkata', ['in']],
  ['Kochi', 'Kerala', 'India', 9.9312, 76.2673, 'Asia/Kolkata', ['cochin', 'in']],
  ['Chandigarh', 'Chandigarh', 'India', 30.7333, 76.7794, 'Asia/Kolkata', ['in']],
  ['Lucknow', 'Uttar Pradesh', 'India', 26.8467, 80.9462, 'Asia/Kolkata', ['in']],
  ['Varanasi', 'Uttar Pradesh', 'India', 25.3176, 82.9739, 'Asia/Kolkata', ['benares', 'in']],
  ['Goa', 'Goa', 'India', 15.2993, 74.124, 'Asia/Kolkata', ['panaji', 'in']],
  ['Kathmandu', 'Bagmati', 'Nepal', 27.7172, 85.324, 'Asia/Kathmandu', ['np']],
  ['Colombo', 'Western Province', 'Sri Lanka', 6.9271, 79.8612, 'Asia/Colombo', ['lk']],
  ['Dhaka', 'Dhaka', 'Bangladesh', 23.8103, 90.4125, 'Asia/Dhaka', ['bd']],
  ['Chittagong', 'Chittagong', 'Bangladesh', 22.3569, 91.7832, 'Asia/Dhaka', ['chattogram', 'bd']],
  ['Karachi', 'Sindh', 'Pakistan', 24.8607, 67.0011, 'Asia/Karachi', ['pk']],
  ['Lahore', 'Punjab', 'Pakistan', 31.5204, 74.3587, 'Asia/Karachi', ['pk']],
  ['Islamabad', 'Islamabad', 'Pakistan', 33.6844, 73.0479, 'Asia/Karachi', ['pk']],
  ['Kabul', 'Kabul', 'Afghanistan', 34.5553, 69.2075, 'Asia/Kabul', ['af']],
  ['Dubai', 'Dubai', 'United Arab Emirates', 25.2048, 55.2708, 'Asia/Dubai', ['uae', 'ae']],
  ['Abu Dhabi', 'Abu Dhabi', 'United Arab Emirates', 24.4539, 54.3773, 'Asia/Dubai', ['uae', 'ae']],
  ['Doha', 'Doha', 'Qatar', 25.2854, 51.531, 'Asia/Qatar', ['qa']],
  ['Kuwait City', 'Al Asimah', 'Kuwait', 29.3759, 47.9774, 'Asia/Kuwait', ['kw']],
  ['Manama', 'Capital', 'Bahrain', 26.2285, 50.586, 'Asia/Bahrain', ['bh']],
  ['Muscat', 'Muscat', 'Oman', 23.588, 58.3829, 'Asia/Muscat', ['om']],
  ['Riyadh', 'Riyadh', 'Saudi Arabia', 24.7136, 46.6753, 'Asia/Riyadh', ['sa']],
  ['Jeddah', 'Makkah', 'Saudi Arabia', 21.4858, 39.1925, 'Asia/Riyadh', ['sa']],
  ['Amman', 'Amman', 'Jordan', 31.9454, 35.9284, 'Asia/Amman', ['jo']],
  ['Beirut', 'Beirut', 'Lebanon', 33.8938, 35.5018, 'Asia/Beirut', ['lb']],
  ['Tel Aviv', 'Tel Aviv', 'Israel', 32.0853, 34.7818, 'Asia/Jerusalem', ['il']],
  ['Jerusalem', 'Jerusalem', 'Israel', 31.7683, 35.2137, 'Asia/Jerusalem', ['il']],
  ['Haifa', 'Haifa', 'Israel', 32.794, 34.9896, 'Asia/Jerusalem', ['il']],
  ['Baghdad', 'Baghdad', 'Iraq', 33.3152, 44.3661, 'Asia/Baghdad', ['iq']],
  ['Tehran', 'Tehran', 'Iran', 35.6892, 51.389, 'Asia/Tehran', ['ir']],
  ['Almaty', 'Almaty', 'Kazakhstan', 43.222, 76.8512, 'Asia/Almaty', ['kz']],
  ['Astana', 'Astana', 'Kazakhstan', 51.1694, 71.4491, 'Asia/Almaty', ['nur-sultan', 'kz']],
  ['Tashkent', 'Tashkent', 'Uzbekistan', 41.2995, 69.2401, 'Asia/Tashkent', ['uz']],
  ['Ulaanbaatar', 'Ulaanbaatar', 'Mongolia', 47.8864, 106.9057, 'Asia/Ulaanbaatar', ['mn']],

  // Africa
  ['Cairo', 'Cairo', 'Egypt', 30.0444, 31.2357, 'Africa/Cairo', ['eg']],
  ['Alexandria', 'Alexandria', 'Egypt', 31.2001, 29.9187, 'Africa/Cairo', ['eg']],
  ['Lagos', 'Lagos', 'Nigeria', 6.5244, 3.3792, 'Africa/Lagos', ['ng']],
  ['Abuja', 'FCT', 'Nigeria', 9.0765, 7.3986, 'Africa/Lagos', ['ng']],
  ['Nairobi', 'Nairobi', 'Kenya', -1.2921, 36.8219, 'Africa/Nairobi', ['ke']],
  ['Mombasa', 'Mombasa', 'Kenya', -4.0435, 39.6682, 'Africa/Nairobi', ['ke']],
  ['Johannesburg', 'Gauteng', 'South Africa', -26.2041, 28.0473, 'Africa/Johannesburg', ['joburg', 'za']],
  ['Cape Town', 'Western Cape', 'South Africa', -33.9249, 18.4241, 'Africa/Johannesburg', ['za']],
  ['Durban', 'KwaZulu-Natal', 'South Africa', -29.8587, 31.0218, 'Africa/Johannesburg', ['za']],
  ['Pretoria', 'Gauteng', 'South Africa', -25.7479, 28.2293, 'Africa/Johannesburg', ['za']],
  ['Casablanca', 'Casablanca-Settat', 'Morocco', 33.5731, -7.5898, 'Africa/Casablanca', ['ma']],
  ['Marrakech', 'Marrakech-Safi', 'Morocco', 31.6295, -7.9811, 'Africa/Casablanca', ['marrakesh', 'ma']],
  ['Rabat', 'Rabat-Sale-Kenitra', 'Morocco', 34.0209, -6.8416, 'Africa/Casablanca', ['ma']],
  ['Algiers', 'Algiers', 'Algeria', 36.7538, 3.0588, 'Africa/Algiers', ['dz']],
  ['Tunis', 'Tunis', 'Tunisia', 36.8065, 10.1815, 'Africa/Tunis', ['tn']],
  ['Accra', 'Greater Accra', 'Ghana', 5.6037, -0.187, 'Africa/Accra', ['gh']],
  ['Addis Ababa', 'Addis Ababa', 'Ethiopia', 9.032, 38.7469, 'Africa/Addis_Ababa', ['et']],
  ['Dar es Salaam', 'Dar es Salaam', 'Tanzania', -6.7924, 39.2083, 'Africa/Dar_es_Salaam', ['tz']],
  ['Kampala', 'Central', 'Uganda', 0.3476, 32.5825, 'Africa/Kampala', ['ug']],
  ['Kigali', 'Kigali', 'Rwanda', -1.9441, 30.0619, 'Africa/Kigali', ['rw']],
  ['Dakar', 'Dakar', 'Senegal', 14.7167, -17.4677, 'Africa/Dakar', ['sn']],
  ['Abidjan', 'Lagunes', 'Ivory Coast', 5.36, -4.0083, 'Africa/Abidjan', ['ci', "cote d'ivoire"]],
  ['Kinshasa', 'Kinshasa', 'Democratic Republic of the Congo', -4.4419, 15.2663, 'Africa/Kinshasa', ['cd', 'drc']],
  ['Luanda', 'Luanda', 'Angola', -8.839, 13.2894, 'Africa/Luanda', ['ao']],
  ['Harare', 'Harare', 'Zimbabwe', -17.8252, 31.0335, 'Africa/Harare', ['zw']],
  ['Lusaka', 'Lusaka', 'Zambia', -15.3875, 28.3228, 'Africa/Lusaka', ['zm']],
  ['Maputo', 'Maputo', 'Mozambique', -25.9692, 32.5732, 'Africa/Maputo', ['mz']],
  ['Windhoek', 'Khomas', 'Namibia', -22.5609, 17.0658, 'Africa/Windhoek', ['na']],
  ['Gaborone', 'South-East', 'Botswana', -24.6282, 25.9231, 'Africa/Gaborone', ['bw']],
  ['Antananarivo', 'Analamanga', 'Madagascar', -18.8792, 47.5079, 'Indian/Antananarivo', ['mg']],
  ['Port Louis', 'Port Louis', 'Mauritius', -20.1609, 57.5012, 'Indian/Mauritius', ['mu']],

  // Oceania
  ['Sydney', 'New South Wales', 'Australia', -33.8688, 151.2093, 'Australia/Sydney', ['nsw', 'au']],
  ['Melbourne', 'Victoria', 'Australia', -37.8136, 144.9631, 'Australia/Melbourne', ['vic', 'au']],
  ['Brisbane', 'Queensland', 'Australia', -27.4698, 153.0251, 'Australia/Brisbane', ['qld', 'au']],
  ['Perth', 'Western Australia', 'Australia', -31.9505, 115.8605, 'Australia/Perth', ['wa', 'au']],
  ['Adelaide', 'South Australia', 'Australia', -34.9285, 138.6007, 'Australia/Adelaide', ['sa', 'au']],
  ['Canberra', 'Australian Capital Territory', 'Australia', -35.2809, 149.13, 'Australia/Sydney', ['act', 'au']],
  ['Hobart', 'Tasmania', 'Australia', -42.8821, 147.3272, 'Australia/Hobart', ['tas', 'au']],
  ['Darwin', 'Northern Territory', 'Australia', -12.4634, 130.8456, 'Australia/Darwin', ['nt', 'au']],
  ['Gold Coast', 'Queensland', 'Australia', -28.0167, 153.4, 'Australia/Brisbane', ['qld', 'au']],
  ['Byron Bay', 'New South Wales', 'Australia', -28.6474, 153.602, 'Australia/Sydney', ['nsw', 'au']],
  ['Auckland', 'Auckland', 'New Zealand', -36.8485, 174.7633, 'Pacific/Auckland', ['nz']],
  ['Wellington', 'Wellington', 'New Zealand', -41.2865, 174.7762, 'Pacific/Auckland', ['nz']],
  ['Christchurch', 'Canterbury', 'New Zealand', -43.5321, 172.6362, 'Pacific/Auckland', ['nz']],
  ['Queenstown', 'Otago', 'New Zealand', -45.0312, 168.6626, 'Pacific/Auckland', ['nz']],
  ['Dunedin', 'Otago', 'New Zealand', -45.8788, 170.5028, 'Pacific/Auckland', ['nz']],
  ['Suva', 'Central', 'Fiji', -18.1416, 178.4419, 'Pacific/Fiji', ['fj']],
  ['Port Moresby', 'National Capital', 'Papua New Guinea', -9.4438, 147.1803, 'Pacific/Port_Moresby', ['pg']],
  ['Papeete', 'Tahiti', 'French Polynesia', -17.5516, -149.5585, 'Pacific/Tahiti', ['pf']],

  // Secondary / Homonym Disambiguation Cities (placed AFTER primary namesakes above)
  ['London', 'Ontario', 'Canada', 42.9849, -81.2453, 'America/Toronto', ['on', 'ca']],
  ['Paris', 'Texas', 'United States', 33.6609, -95.5555, 'America/Chicago', ['tx', 'usa', 'us']],
  ['Kingston', 'Ontario', 'Canada', 44.2312, -76.486, 'America/Toronto', ['on', 'ca']],
  ['Hamilton', 'Waikato', 'New Zealand', -37.787, 175.2793, 'Pacific/Auckland', ['nz']],
  ['Aberdeen', 'South Dakota', 'United States', 45.4647, -98.4865, 'America/Chicago', ['sd', 'usa', 'us']],
  ['Birmingham', 'Alabama', 'United States', 33.5186, -86.8104, 'America/Chicago', ['al', 'usa', 'us']],
  ['Athens', 'Georgia', 'United States', 33.9519, -83.3576, 'America/New_York', ['ga', 'usa', 'us']],
  ['Alexandria', 'Virginia', 'United States', 38.8048, -77.0469, 'America/New_York', ['va', 'usa', 'us']],
  ['Rome', 'Georgia', 'United States', 34.257, -85.1647, 'America/New_York', ['ga', 'usa', 'us']],
  ['Melbourne', 'Florida', 'United States', 28.0836, -80.6081, 'America/New_York', ['fl', 'usa', 'us']],
  ['Perth', 'Ontario', 'Canada', 44.899, -76.2486, 'America/Toronto', ['on', 'ca']],
  ['Perth', 'Scotland', 'United Kingdom', 56.395, -3.4308, 'Europe/London', ['uk', 'gb']],
  ['Naples', 'Florida', 'United States', 26.142, -81.7948, 'America/New_York', ['fl', 'usa', 'us']],
  ['Cambridge', 'Ontario', 'Canada', 43.3616, -80.3144, 'America/Toronto', ['on', 'ca']],
  ['Richmond', 'British Columbia', 'Canada', 49.1666, -123.1336, 'America/Vancouver', ['bc', 'ca']],
  ['Newcastle', 'New South Wales', 'Australia', -32.9283, 151.7817, 'Australia/Sydney', ['nsw', 'au']],
  ['Rochester', 'Minnesota', 'United States', 44.0121, -92.4802, 'America/Chicago', ['mn', 'usa', 'us']],
  ['Columbus', 'Georgia', 'United States', 32.461, -84.9877, 'America/New_York', ['ga', 'usa', 'us']],
  ['Charleston', 'West Virginia', 'United States', 38.3498, -81.6326, 'America/New_York', ['wv', 'usa', 'us']],
  ['Columbia', 'Missouri', 'United States', 38.9517, -92.3341, 'America/Chicago', ['mo', 'usa', 'us']],
  ['Durham', 'England', 'United Kingdom', 54.7753, -1.5849, 'Europe/London', ['uk', 'gb']],
  ['Oxford', 'Mississippi', 'United States', 34.3665, -89.5192, 'America/Chicago', ['ms', 'usa', 'us']],
  ['Burlington', 'Ontario', 'Canada', 43.3255, -79.799, 'America/Toronto', ['on', 'ca']],
  ['Windsor', 'Ontario', 'Canada', 42.3149, -83.0364, 'America/Toronto', ['on', 'ca']],
  ['Guelph', 'Ontario', 'Canada', 43.5448, -80.2482, 'America/Toronto', ['on', 'ca']],
  ['Mississauga', 'Ontario', 'Canada', 43.589, -79.6441, 'America/Toronto', ['on', 'ca']],
  ['Brampton', 'Ontario', 'Canada', 43.7315, -79.7624, 'America/Toronto', ['on', 'ca']],
  ['Markham', 'Ontario', 'Canada', 43.8561, -79.337, 'America/Toronto', ['on', 'ca']],
  ['Surrey', 'British Columbia', 'Canada', 49.1913, -122.849, 'America/Vancouver', ['bc', 'ca']],
  ['Burnaby', 'British Columbia', 'Canada', 49.2488, -122.9805, 'America/Vancouver', ['bc', 'ca']],
  ['Moncton', 'New Brunswick', 'Canada', 46.0878, -64.7782, 'America/Moncton', ['nb', 'ca']],
  ['Fredericton', 'New Brunswick', 'Canada', 45.9636, -66.6431, 'America/Moncton', ['nb', 'ca']],
  ['Charlottetown', 'Prince Edward Island', 'Canada', 46.2382, -63.1311, 'America/Halifax', ['pei', 'pe', 'ca']]
];

const CITIES = CITY_TABLE.map(([name, region, country, lat, lon, iana, aliases]) => ({
  name,
  region,
  country,
  label: region && region !== name ? `${name}, ${region}, ${country}` : `${name}, ${country}`,
  lat,
  lon,
  iana,
  aliases: aliases || []
}));

export const OFFLINE_CITY_COUNT = CITIES.length;
export function getOfflineCities() {
  return CITIES;
}

// Letters NFD does not decompose, so "Tromso" and "Lodz" match "Tromsø" and "Łódź".
const TRANSLIT = { ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ß: 'ss', ð: 'd', þ: 'th', ı: 'i' };

function fold(str) {
  return String(str ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[øæœłđßðþı]/g, (ch) => TRANSLIT[ch])
    .replace(/[.,/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isValidDate(str) {
  if (!str || !DATE_RE.test(str)) return false;
  try {
    parseDate(str);
    return true;
  } catch {
    return false;
  }
}

/**
 * Deterministic historical IANA UTC offset lookup (hours + minutes + DST ambiguity).
 */
export function resolveUtcOffsetForDate(date, time, iana) {
  const effectiveDate = isValidDate(date) ? date : '2000-01-01';
  const effectiveTime = time && TIME_RE.test(time) ? time : '12:00';
  const [hh, mm] = effectiveTime.split(':').map(Number);
  const utcOffset = utcOffsetFor(effectiveDate, effectiveTime, iana);
  const status = wallTimeStatus(effectiveDate, hh * 60 + mm, iana);
  return {
    utcOffset,
    utcOffsetMinutes: Math.round(utcOffset * 60),
    ambiguous: status !== 'ok',
    wallTimeStatus: status
  };
}

function scoreCity(city, rawQuery) {
  const q = fold(rawQuery);
  if (!q) return 0;

  const cityName = fold(city.name);
  const regionName = fold(city.region);
  const countryName = fold(city.country);
  const fullLabel = fold(city.label);
  const aliases = city.aliases.map(fold);

  if (q === cityName || q === fullLabel) return 1000;
  if (aliases.includes(q)) return 950;

  // Split "City, Qualifier" when comma is present
  const parts = String(rawQuery).split(',').map((s) => fold(s)).filter(Boolean);
  const head = parts[0] || q;
  const qualifiers = parts.slice(1);

  let score = 0;
  if (cityName === head) score += 700;
  else if (aliases.includes(head)) score += 650;
  else if (cityName.startsWith(head)) score += 450;
  else if (cityName.includes(head) && head.length >= 3) score += 250;
  else if (fullLabel.includes(q) && q.length >= 3) score += 200;

  if (qualifiers.length > 0) {
    if (score === 0) return 0;
    let matchedAll = true;
    for (const qual of qualifiers) {
      if (
        regionName === qual ||
        countryName === qual ||
        aliases.includes(qual) ||
        regionName.startsWith(qual) ||
        countryName.startsWith(qual)
      ) {
        score += 180;
      } else {
        matchedAll = false;
      }
    }
    // A qualifier that contradicts this city ("London, Ontario" vs London, UK) rules it out.
    if (!matchedAll) return 0;
  } else if (score === 0) {
    // Space-separated tokens like "boulder colorado" or "london on" (whole-word/prefix match, never mid-word substrings)
    const tokens = q.split(' ').filter(Boolean);
    if (tokens.length > 1) {
      const words = `${cityName} ${regionName} ${countryName} ${aliases.join(' ')}`.split(' ').filter(Boolean);
      const cityWords = cityName.split(' ').filter(Boolean);
      const matched = tokens.filter((t) => words.some((w) => w === t || (t.length >= 3 && w.startsWith(t))));
      if (matched.length === tokens.length) {
        score += cityWords.some((w) => w === tokens[0] || (tokens[0].length >= 3 && w.startsWith(tokens[0]))) ? 550 : 300;
      }
    }
  }

  return Math.max(0, score);
}

function enrichCandidate(raw, date, time) {
  const offset = raw.iana
    ? resolveUtcOffsetForDate(date, time, raw.iana)
    : Number.isFinite(raw.utcOffset)
      ? { utcOffset: raw.utcOffset, utcOffsetMinutes: Math.round(raw.utcOffset * 60), ambiguous: false }
      // No zone and no offset (e.g. a geocoder hit): never invent UTC+0; leave it unknown.
      : { utcOffset: null, utcOffsetMinutes: null, ambiguous: false };
  return {
    name: raw.name,
    ...(raw.region ? { region: raw.region } : {}),
    country: raw.country || '',
    label: raw.label || [raw.name, raw.region, raw.country].filter(Boolean).join(', '),
    lat: raw.lat,
    lon: raw.lon,
    iana: raw.iana,
    utcOffset: offset.utcOffset,
    utcOffsetMinutes: offset.utcOffsetMinutes,
    ambiguous: offset.ambiguous
  };
}

const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado',
  CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia',
  HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky',
  LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota',
  OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
  SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont',
  VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico'
};
// Province/state codes outside the US, keyed by the hit's ISO country code.
const REGION_CODES = {
  CA: {
    AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
    NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
    QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon'
  },
  AU: {
    NSW: 'New South Wales', VIC: 'Victoria', QLD: 'Queensland', WA: 'Western Australia', SA: 'South Australia',
    TAS: 'Tasmania', ACT: 'Australian Capital Territory', NT: 'Northern Territory'
  }
};
const COUNTRY_ALIASES = {
  usa: 'united states', us: 'united states', america: 'united states',
  uk: 'united kingdom', britain: 'united kingdom', england: 'united kingdom', scotland: 'united kingdom', wales: 'united kingdom',
  uae: 'united arab emirates', holland: 'the netherlands', netherlands: 'the netherlands'
};

/** True when every comma qualifier ("IL", "Colorado", "USA") agrees with a geocoder hit. */
function matchesQualifiers(hit, qualifiers, { countryCodes = true } = {}) {
  const region = fold(hit.region);
  const country = fold(hit.country);
  const cc = String(hit.countryCode || '').toUpperCase();
  return qualifiers.every((qual) => {
    const code = qual.toUpperCase();
    const codes = cc === 'US' || country === 'united states'
      ? US_STATES
      : cc === 'CA' || country === 'canada'
        ? REGION_CODES.CA
        : cc === 'AU' || country === 'australia' ? REGION_CODES.AU : null;
    const state = codes?.[code];
    if (state && region === fold(state)) return true;
    if (countryCodes && code.length === 2 && cc && (code === cc || (code === 'UK' && cc === 'GB'))) return true;
    const alias = COUNTRY_ALIASES[qual];
    if (alias && (country === alias || country.endsWith(alias))) return true;
    return (
      (qual.length >= 2 && (region === qual || country === qual)) ||
      (qual.length >= 3 && (region.includes(qual) || country.includes(qual)))
    );
  });
}

/** Expand a leading "Ft"/"St" abbreviation ("Ft Worth" -> "Fort Worth", "St. Paul" -> "Saint Paul"). */
function expandAbbreviations(name) {
  return name.replace(/^ft\.?\s+/i, 'Fort ').replace(/^st\.?\s+/i, 'Saint ');
}

/** One Open-Meteo lookup. Throws on a network error, timeout or non-2xx so callers can tell "no hits" from "down". */
async function openMeteoSearch(name, fetchImpl, signal) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`;
  const res = await fetchImpl(url, { headers: { Accept: 'application/json' }, ...(signal ? { signal } : {}) });
  if (!res || !res.ok) throw new Error(`open-meteo ${res?.status}`);
  const body = await res.json();
  const rows = Array.isArray(body?.results) ? body.results : [];
  const valid = rows.filter(
    (r) => r && r.name && Number.isFinite(Number(r.latitude)) && Number.isFinite(Number(r.longitude))
  );
  // Prefer populated places and admin areas; drop heliports, dams, parks when a town exists.
  const populated = valid.filter((r) => /^(PPL|ADM)/.test(String(r.feature_code || '')));
  return (populated.length ? populated : valid).map((r) => ({
    name: r.name,
    region: r.admin1 || '',
    country: r.country || '',
    label: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
    lat: Math.round(Number(r.latitude) * 10000) / 10000,
    lon: Math.round(Number(r.longitude) * 10000) / 10000,
    iana: typeof r.timezone === 'string' && r.timezone.includes('/') ? r.timezone : null,
    countryCode: r.country_code || ''
  }));
}

/**
 * Global geocoder fallback via Open-Meteo (GeoNames-backed; covers towns and suburbs and
 * returns an IANA zone). Comma qualifiers ("Evanston, IL") must agree with every hit, so a
 * contradicting query ("London, Antarctica") still yields nothing.
 */
export async function openMeteoFallback(query, limit, fetchImpl, { timeoutMs = 4000 } = {}) {
  // One deadline for every attempt, so a slow API costs at most `timeoutMs` per search.
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    return await openMeteoAttempts(query, limit, fetchImpl, ctrl?.signal);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function openMeteoAttempts(query, limit, fetchImpl, signal) {
  const parts = String(query).split(',').map((s) => s.trim()).filter(Boolean);
  const head = parts[0] || '';
  const qualifiers = parts.slice(1).map(fold).filter(Boolean);
  if (!head) return [];

  const attempts = [];
  const add = (name) => {
    if (name && !attempts.includes(name)) attempts.push(name);
  };
  if (qualifiers.length) add(String(query).trim());
  add(head);
  add(expandAbbreviations(head));

  for (const name of attempts) {
    let hits = await openMeteoSearch(name, fetchImpl, signal);
    if (qualifiers.length) {
      // A 2-letter code reads as a state first ("Ontario, CA" -> California), then as a country
      // (Ontario, Canada) — both kept, state readings listed first.
      const strict = hits.filter((h) => matchesQualifiers(h, qualifiers, { countryCodes: false }));
      const loose = hits.filter((h) => !strict.includes(h) && matchesQualifiers(h, qualifiers));
      hits = [...strict, ...loose];
    }
    if (hits.length) return hits.slice(0, limit);
  }
  return [];
}

function sameCity(a, b) {
  const key = (c) => `${fold(c.name)}|${fold(c.region)}|${fold(c.country)}`;
  if (key(a) === key(b)) return true;
  return (
    fold(a.name) === fold(b.name) &&
    Math.abs(Number(a.lat) - Number(b.lat)) < 0.15 &&
    Math.abs(Number(a.lon) - Number(b.lon)) < 0.15
  );
}

// Results computed while Open-Meteo was failing: not cached anywhere, so recovery shows at once.
const DEGRADED = new WeakSet();

/**
 * True when a candidate is clearly the place typed: its name is the typed city ("Evanston, IL"
 * -> Evanston), never a city that merely contains the letters ("Kent" -> Tashkent).
 */
export function namesTypedPlace(query, candidate) {
  // Open-Meteo matches by prefix ("Muenchen" -> Münchendorf), so its hits need the same check.
  // A name typed in another script than the hit's leaves the zone unknown rather than guessed.
  const city = CITIES.find((c) => c.label === candidate?.label);
  return cityNamesHead(city || { name: candidate?.name, label: candidate?.label, aliases: [] }, query);
}

/** A city whose name (or exact alias) is the typed head; "Boulder Colorado" names Boulder too. */
function cityNamesHead(city, query) {
  const raw = String(query).split(',')[0];
  const head = fold(raw);
  const heads = new Set([head, fold(expandAbbreviations(raw.trim()))]);
  const name = fold(city.name);
  if (!name) return false;
  return heads.has(name) || head.startsWith(`${name} `) ||
    city.aliases.some((a) => heads.has(fold(a))) || fold(city.label) === fold(query);
}

function detectNameAmbiguity(query, matches) {
  const rawHead = String(query || '').split(',')[0].trim();
  const heads = new Set([fold(rawHead), fold(expandAbbreviations(rawHead))].filter(Boolean));
  if (!heads.size || !Array.isArray(matches) || matches.length < 2) {
    return { nameAmbiguous: false, alternatives: [] };
  }
  const distinct = [];
  for (const m of matches) {
    if (!m || !heads.has(fold(m.name))) continue;
    if (!distinct.some((d) => sameCity(d, m))) distinct.push(m);
  }
  if (distinct.length < 2) {
    return { nameAmbiguous: false, alternatives: [] };
  }
  const alternatives = distinct.slice(0, 6).map((c) =>
    c.label || [c.name, c.region, c.country].filter(Boolean).join(', ')
  );
  return { nameAmbiguous: true, alternatives };
}

/**
 * Resolve a free-text city/region query into candidate places with historical IANA offsets.
 *
 * @param {string} query
 * @param {{
 *   date?: string,
 *   time?: string,
 *   limit?: number,
 *   env?: any,
 *   geocodeFallback?: (query: string, limit: number) => Promise<Array<any>>,
 *   fetchImpl?: typeof fetch
 * }} [options]
 */
export async function resolvePlace(query, options = {}) {
  const q = typeof query === 'string' ? query.trim() : '';
  if (!q) return { query: '', candidates: [], nameAmbiguous: false };

  const date = isValidDate(options.date) ? options.date : null;
  const time = options.time && TIME_RE.test(options.time) ? options.time : null;
  const limit = Math.max(1, Math.min(10, Number(options.limit) || 5));

  const cacheKey = `places:v3:${fold(q)}:${date || 'default'}:${time || '12:00'}:${limit}`;
  if (options.env?.CALC_CACHE && !options.geocodeFallback && !options.fetchImpl) {
    try {
      const cached = await options.env.CALC_CACHE.get(cacheKey);
      if (cached) return JSON.parse(cached);
    } catch {
      // Cache miss or unavailable; compute fresh.
    }
  }

  const scored = [];
  CITIES.forEach((city, i) => {
    const s = scoreCity(city, q);
    if (s > 0) scored.push({ city, s, i });
  });
  // Ties keep table order: the better-known city of a shared name is listed first.
  scored.sort((a, b) => b.s - a.s || a.i - b.i);

  let poolMatches = scored.map((x) => x.city);
  let rawMatches = poolMatches.slice(0, limit);
  let externalFailed = false;

  if (typeof options.geocodeFallback === 'function') {
    if (rawMatches.length === 0) {
      const ext = await options.geocodeFallback(q, limit);
      if (Array.isArray(ext)) {
        poolMatches = ext;
        rawMatches = ext.slice(0, limit);
      }
    }
  } else if (options.env?.ENABLE_EXTERNAL_GEOCODE === 'true' || typeof options.fetchImpl === 'function') {
    // Ask Open-Meteo unless an offline city is named and every qualifier fits it exactly
    // ("Boulder, CO" answers at once). A town sharing letters with a big city ("Kent" in
    // "Tashkent") or a qualifier the index only half-matches ("Richmond, CA" vs Richmond,
    // British Columbia) still goes out, and the named town is listed first.
    const f = options.fetchImpl || globalThis.fetch;
    const head = fold(q.split(',')[0]);
    const qualifiers = q.split(',').slice(1).map(fold).filter(Boolean);
    // An alias fits exactly ("Tokyo, JP"), except a code that is also a US state on a non-US
    // city: "Richmond, CA" may mean California, so the geocoder is asked.
    const fitsExactly = (city) => qualifiers.every((qual) =>
      matchesQualifiers(city, [qual], { countryCodes: false }) ||
      (qual.length <= 3 && city.aliases.some((a) => fold(a) === qual) && !(US_STATES[qual.toUpperCase()] && fold(city.country) !== 'united states')));
    const named = scored.filter((x) => cityNamesHead(x.city, q) && fitsExactly(x.city)).map((x) => x.city);
    if (!named.length && head.length >= 1 && q.length >= 2 && typeof f === 'function') {
      let ext = [];
      try {
        ext = await openMeteoFallback(q, limit, f);
      } catch {
        externalFailed = true;
      }
      const heads = new Set([head, fold(expandAbbreviations(q.split(',')[0].trim()))]);
      const exactExt = ext.filter((h) => heads.has(fold(h.name)));
      const otherExt = ext.filter((h) => !heads.has(fold(h.name)));
      const merged = [];
      for (const c of [...exactExt, ...scored.map((x) => x.city), ...otherExt]) {
        if (!merged.some((m) => sameCity(m, c))) merged.push(c);
      }
      poolMatches = merged;
      rawMatches = merged.slice(0, limit);
    }
  }

  const candidates = rawMatches.map((m) => enrichCandidate(m, date, time));
  const ambiguity = detectNameAmbiguity(q, poolMatches);
  const result = {
    query: q,
    candidates,
    ...(ambiguity.nameAmbiguous
      ? { nameAmbiguous: true, alternatives: ambiguity.alternatives }
      : { nameAmbiguous: false })
  };
  if (externalFailed) DEGRADED.add(result);

  // A failed Open-Meteo call leaves an offline-only answer; don't pin that for a day.
  if (options.env?.CALC_CACHE && candidates.length > 0 && !externalFailed && !options.geocodeFallback && !options.fetchImpl) {
    try {
      await options.env.CALC_CACHE.put(cacheKey, JSON.stringify(result), { expirationTtl: 86400 });
    } catch {
      // Ignore cache write errors.
    }
  }

  return result;
}

/** HTTP handler for `GET /api/v1/places?q=...&date=...&time=...`. */
export async function handlePlacesRequest(request, env) {
  const url = new URL(request.url);
  if (
    url.searchParams.has('labels') ||
    url.searchParams.has('geneKeysLabels') ||
    url.searchParams.has('includeSpectrum')
  ) {
    return Response.json(
      { error: 'labels_not_supported', message: 'Gene Keys labels already come with every Gene Keys fact, credited to genekeys.com; the engine\'s labels option is not supported.' },
      { status: 400 }
    );
  }
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) {
    return Response.json(
      { error: 'missing_query', message: 'Provide ?q=<city or place>' },
      { status: 400 }
    );
  }
  if (q.length > 200) {
    return Response.json(
      { error: 'query_too_long', message: 'Query must be 200 characters or fewer.' },
      { status: 400 }
    );
  }
  const date = url.searchParams.get('date') || undefined;
  const time = url.searchParams.get('time') || undefined;
  if (date && !isValidDate(date)) {
    return Response.json({ error: 'invalid_date', message: 'date must be a valid calendar date (YYYY-MM-DD)' }, { status: 400 });
  }
  if (time && !TIME_RE.test(time)) {
    return Response.json({ error: 'invalid_time', message: 'time must be HH:MM (24h)' }, { status: 400 });
  }
  const limitParam = url.searchParams.get('limit');
  const limit = limitParam ? Math.max(1, Math.min(10, parseInt(limitParam, 10) || 5)) : 5;

  const result = await resolvePlace(q, { date, time, limit, env });
  return Response.json(result, {
    status: 200,
    headers: { 'cache-control': DEGRADED.has(result) ? 'no-store' : 'public, max-age=3600' }
  });
}
