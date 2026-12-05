/**
 * Canonical procedure catalog for the Austin, TX Hospital Price Atlas (v1).
 *
 * All 10 codes are widely-billed CPT procedures verified against live Austin-area
 * hospital Machine-Readable Files (MRFs) published under 45 CFR Part 180.
 *
 * Sorted lexicographically by CPT code for deterministic output.
 */
export const PROCEDURES = Object.freeze([
  {
    code: '59409',
    code_type: 'CPT',
    category: 'Obstetrics',
    label: 'Vaginal Delivery Only',
    description: 'Facility charge for vaginal delivery only (excluding antepartum and postpartum office visits).'
  },
  {
    code: '70551',
    code_type: 'CPT',
    category: 'Imaging — MRI',
    label: 'Brain MRI without Contrast',
    description: 'Magnetic resonance imaging of brain including brain stem, without contrast material.'
  },
  {
    code: '74177',
    code_type: 'CPT',
    category: 'Imaging — CT',
    label: 'CT Abdomen & Pelvis with Contrast',
    description: 'Computed tomography of abdomen and pelvis with contrast material(s).'
  },
  {
    code: '76700',
    code_type: 'CPT',
    category: 'Imaging — Ultrasound',
    label: 'Abdominal Ultrasound, Complete',
    description: 'Complete real-time ultrasound of the abdomen with image documentation.'
  },
  {
    code: '80053',
    code_type: 'CPT',
    category: 'Laboratory',
    label: 'Comprehensive Metabolic Panel (CMP)',
    description: 'Standard 14-test blood chemistry panel measuring liver, kidney, electrolyte, and glucose levels.'
  },
  {
    code: '85025',
    code_type: 'CPT',
    category: 'Laboratory',
    label: 'Complete Blood Count (CBC) with Differential',
    description: 'Automated complete blood count including white blood cell differential and platelet count.'
  },
  {
    code: '93005',
    code_type: 'CPT',
    category: 'Cardiology',
    label: 'Electrocardiogram (ECG/EKG), Tracing Only',
    description: 'Hospital facility technical tracing for a routine 12-lead electrocardiogram.'
  },
  {
    code: '93306',
    code_type: 'CPT',
    category: 'Cardiology',
    label: 'Echocardiogram (TTE) with Doppler',
    description: 'Complete transthoracic echocardiography with spectral and color flow Doppler.'
  },
  {
    code: '99283',
    code_type: 'CPT',
    category: 'Emergency',
    label: 'Emergency Department Visit, Level 3',
    description: 'Emergency department facility visit for evaluation and management of low-to-moderate severity.'
  },
  {
    code: '99284',
    code_type: 'CPT',
    category: 'Emergency',
    label: 'Emergency Department Visit, Level 4',
    description: 'Emergency department facility visit for evaluation and management of moderate severity.'
  }
]);

export const PROCEDURE_CODES = Object.freeze(PROCEDURES.map((p) => p.code));
export const PROCEDURE_CODE_SET = new Set(PROCEDURE_CODES);
