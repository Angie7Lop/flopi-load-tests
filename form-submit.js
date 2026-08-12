import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

/**
 * Diagnóstico de fallos — 10 usuarios NUEVOS por segundo.
 * Clasifica: 2xx | timeout | EOF | 4xx | 5xx | otro
 *
 * Corre: .\run.ps1
 */
export const options = {
  scenarios: {
    arrivals: {
      executor: 'constant-arrival-rate',
      rate: 10,
      timeUnit: '1s',
      duration: '1m',
      preAllocatedVUs: 50,
      maxVUs: 200,
      gracefulStop: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<1'],
    http_req_duration: ['p(95)<30000'],
  },
};

const ok2xx = new Counter('diag_ok_2xx');
const errTimeout = new Counter('diag_err_timeout');
const errEof = new Counter('diag_err_eof');
const err4xx = new Counter('diag_err_4xx');
const err5xx = new Counter('diag_err_5xx');
const errOther = new Counter('diag_err_other');
const errByStatus = new Counter('diag_http_status'); // tag: code

const TOOLBOX_URL = (__ENV.TOOLBOX_URL || 'https://dev.toolbox.flopi.ai/api/v1').replace(/\/$/, '');
const TOKEN = __ENV.FLOPI_TOKEN || __ENV.TOKEN || '';

const FORM_ID = '6a7c87225a6d37bafe29a0b6';
const FLOW_ID = 'ab4b1229-0c29-49c6-8fa2-0923316be76c';
const WORKSPACE_ID = '62123c66-e221-4493-92c2-b5388b1471df';
const USER_ID = '002757d3-7333-4844-b043-65f18c1e8474';

const FIELD_IDS = {
  nombre: '6a7c87225a6d37bafe29a0b7',
  apellido: '6a7c87225a6d37bafe29a0b8',
  correo: '6a7c87225a6d37bafe29a0b9',
};

/** Clasifica la respuesta y cuenta el tipo de fallo/éxito */
function diagnose(res, step) {
  const tags = { step };
  const status = res.status;
  const err = String(res.error || '').toLowerCase();

  if (status >= 200 && status < 300) {
    ok2xx.add(1, tags);
    errByStatus.add(1, { step, code: String(status) });
    return 'ok';
  }

  // Sin respuesta HTTP usable
  if (status === 0 || status === undefined) {
    if (err.includes('timeout')) {
      errTimeout.add(1, tags);
      return 'timeout';
    }
    if (err.includes('eof')) {
      errEof.add(1, tags);
      return 'eof';
    }
    errOther.add(1, tags);
    return 'other';
  }

  errByStatus.add(1, { step, code: String(status) });

  if (status >= 500) {
    err5xx.add(1, tags);
    const body = String(res.body || '').slice(0, 180);
    console.warn(`[${step}] HTTP ${status} body=${body}`);
    return '5xx';
  }
  if (status >= 400) {
    err4xx.add(1, tags);
    const body = String(res.body || '').slice(0, 180);
    console.warn(`[${step}] HTTP ${status} body=${body}`);
    return '4xx';
  }

  errOther.add(1, tags);
  console.warn(`[${step}] unexpected status=${status} error=${res.error || ''}`);
  return 'other';
}

function emptyValue(text) {
  return {
    value: text,
    signatureName: '',
    multivalues: [],
    tablevalues: [],
    comment_color: null,
    filled: '',
  };
}

function fieldTemplate(key, name, fieldId, text) {
  return {
    allowRepeatedOptions: true,
    authenticationType: 'no',
    authenticationValue: '',
    columnGroups: [],
    columns: [],
    dateLimitType: 'normal',
    dateType: 'normal',
    dependencies: [],
    dependent_field: '',
    dependent_value: '',
    exclusiveChecks: false,
    headers: [],
    key,
    method: 'GET',
    metric: '',
    name,
    noEditable: false,
    onlyIntegers: false,
    options: [],
    optionsKeys: ['$'],
    optionsValue: '$',
    options_name_attr: '',
    params: [],
    payload: '',
    rowsLimit: 20,
    saveInTables: false,
    section: null,
    signatureWithName: false,
    type_field: 'text',
    url: '',
    value: emptyValue(text),
    _id: fieldId,
  };
}

function buildFields(nombre, apellido, correo) {
  return [
    fieldTemplate('nombre', 'Nombre', FIELD_IDS.nombre, nombre),
    fieldTemplate('apellido', 'Apellido', FIELD_IDS.apellido, apellido),
    fieldTemplate('correo', 'Correo electrónico', FIELD_IDS.correo, correo),
  ];
}

function formSkeleton(fields) {
  return {
    name: 'Crear registro',
    public: true,
    users_functions: [],
    erasable: true,
    fields,
    flowId: FLOW_ID,
    saveInTables: false,
    sections: [],
    version: 1,
    _id: FORM_ID,
  };
}

function authHeaders() {
  return {
    Authorization: `Bearer ${TOKEN}`,
    'Content-Type': 'application/json',
  };
}

export function setup() {
  if (!TOKEN) {
    throw new Error('Falta FLOPI_TOKEN en .env');
  }
  console.log(`Diagnóstico: 10 arrivals/s × 1m → ${TOOLBOX_URL}`);
  return { toolboxUrl: TOOLBOX_URL };
}

export default function (data) {
  const uniq = `${__VU}-${__ITER}-${Date.now()}`;
  const correo = `carga.${uniq}@test.com`;
  const fields = buildFields('Carga', `VU${__VU}`, correo);
  const now = new Date().toISOString();

  const createPayload = JSON.stringify({
    form: {
      _id: FORM_ID,
      name: 'Crear registro',
      sections: [],
      fields,
    },
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  });

  const createRes = http.post(`${data.toolboxUrl}/instances`, createPayload, {
    headers: authHeaders(),
    tags: { step: 'create_instance' },
  });

  const postKind = diagnose(createRes, 'POST');
  check(createRes, {
    'POST ok 2xx': () => postKind === 'ok',
  });

  if (postKind !== 'ok') {
    return;
  }

  let instance;
  try {
    const body = createRes.json();
    instance = body.data ?? body;
  } catch (e) {
    errOther.add(1, { step: 'POST_parse' });
    return;
  }

  if (!instance || !instance._id) {
    errOther.add(1, { step: 'POST_no_id' });
    return;
  }

  const submitPayload = JSON.stringify({
    ...instance,
    form: formSkeleton(fields),
    status: 'sent',
    sentTime: Date.now(),
    user: instance.user || USER_ID,
    workspaceId: instance.workspaceId || WORKSPACE_ID,
    updatedAt: new Date().toISOString(),
  });

  const submitRes = http.put(`${data.toolboxUrl}/instances/${instance._id}`, submitPayload, {
    headers: authHeaders(),
    tags: { step: 'submit_instance' },
  });

  const putKind = diagnose(submitRes, 'PUT');
  check(submitRes, {
    'PUT ok 2xx': () => putKind === 'ok',
  });
}
