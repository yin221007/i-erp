import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getInvoiceArchives,
  getPaymentArchives,
  resolvePaymentProject
} from '../../lib/payment-archives.js';

const oldTenthSchoolProject = {
  id: 'vtfty0s4g',
  name: '扬州市老十中',
  clientName: '扬州华泰路桥集团'
};

const oldTenthSchoolPayment = {
  id: 'wyaifff5h',
  projectId: '',
  projectName: '扬州老十中厨房'
};

test('legacy payment name resolves to the unique project alias', () => {
  assert.equal(
    resolvePaymentProject(oldTenthSchoolPayment, [oldTenthSchoolProject])?.id,
    oldTenthSchoolProject.id
  );
});

test('ambiguous aliases do not resolve to an arbitrary project', () => {
  const projects = [
    oldTenthSchoolProject,
    { ...oldTenthSchoolProject, id: 'duplicate-project' }
  ];

  assert.equal(resolvePaymentProject(oldTenthSchoolPayment, projects), undefined);
});

test('invoice archives match through the resolved stable project id', () => {
  const archives = [
    {
      id: 'older-invoice',
      projectId: oldTenthSchoolProject.id,
      projectName: oldTenthSchoolProject.name,
      category: 'Invoice',
      title: '24',
      fileType: 'PDF',
      uploadDate: '2026-01-01T00:00:00.000Z'
    },
    {
      id: 'newer-invoice',
      projectId: oldTenthSchoolProject.id,
      projectName: oldTenthSchoolProject.name,
      category: 'Invoice',
      title: '26',
      fileType: 'PDF',
      uploadDate: '2026-02-01T00:00:00.000Z'
    },
    {
      id: 'drawing',
      projectId: oldTenthSchoolProject.id,
      projectName: oldTenthSchoolProject.name,
      category: 'Drawing',
      title: '老十中餐厅设备布置图',
      fileType: 'DWG',
      uploadDate: '2026-03-01T00:00:00.000Z'
    }
  ];

  assert.deepEqual(
    getInvoiceArchives(oldTenthSchoolPayment, [oldTenthSchoolProject], archives)
      .map(archive => archive.id),
    ['newer-invoice', 'older-invoice']
  );
});

test('a stable project id never accepts another project invoice by client-name fallback', () => {
  const projects = [
    oldTenthSchoolProject,
    {
      id: 'other-project',
      name: '扬州华泰办公楼厨房设备',
      clientName: oldTenthSchoolProject.clientName
    }
  ];
  const payment = {
    ...oldTenthSchoolPayment,
    projectId: oldTenthSchoolProject.id
  };
  const archives = [{
    id: 'wrong-project-invoice',
    projectId: 'other-project',
    projectName: oldTenthSchoolProject.clientName,
    category: 'Invoice',
    title: '办公楼项目发票',
    fileType: 'PDF',
    uploadDate: '2026-02-01T00:00:00.000Z'
  }];

  assert.deepEqual(getInvoiceArchives(payment, projects, archives), []);
});

test('legacy invoice attachments in workflow nodes remain visible to payment preview', () => {
  const project = {
    ...oldTenthSchoolProject,
    manager: '项目经理',
    nodes: [{
      id: 'invoice-node',
      attachments: [{
        id: 'legacy-node-invoice',
        name: '历史流程发票.pdf',
        url: '/api/uploads/legacy-invoice.pdf',
        type: 'application/pdf',
        size: '128 KB',
        uploadDate: '2026-03-01T00:00:00.000Z',
        category: 'Invoice'
      }]
    }]
  };
  const payment = {
    ...oldTenthSchoolPayment,
    projectId: project.id
  };

  const result = getInvoiceArchives(payment, [project], []);

  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    id: 'legacy-node-invoice',
    title: '历史流程发票',
    category: 'Invoice',
    projectId: project.id,
    projectName: project.name,
    fileType: 'PDF',
    size: '128 KB',
    uploadDate: '2026-03-01T00:00:00.000Z',
    createdAt: '2026-03-01T00:00:00.000Z',
    uploader: '项目经理',
    url: '/api/uploads/legacy-invoice.pdf'
  });
});

test('formal invoice archive wins over the same workflow attachment', () => {
  const project = {
    ...oldTenthSchoolProject,
    nodes: [{
      id: 'invoice-node',
      attachments: [{
        id: 'same-invoice',
        name: '节点名称.pdf',
        url: '/api/uploads/same-invoice.pdf',
        type: 'application/pdf',
        size: '128 KB',
        uploadDate: '2026-03-01T00:00:00.000Z',
        category: 'Invoice'
      }]
    }]
  };
  const payment = {
    ...oldTenthSchoolPayment,
    projectId: project.id
  };
  const archive = {
    id: 'same-invoice',
    title: '正式档案名称',
    category: 'Invoice',
    projectId: project.id,
    projectName: project.name,
    fileType: 'PDF',
    size: '128 KB',
    uploadDate: '2026-03-01T00:00:00.000Z',
    uploader: '上传人',
    url: '/api/uploads/same-invoice.pdf'
  };

  assert.deepEqual(
    getInvoiceArchives(payment, [project], [archive]),
    [archive]
  );
});

test('payment archives include other categories and historic workflow files once', () => {
  const project = {
    ...oldTenthSchoolProject,
    nodes: [{ attachments: [
      { id: 'flow-audit', name: '审定单.pdf', url: '/api/uploads/audit.pdf', category: 'Audit' },
      { id: 'flow-settlement', name: '结算单.xlsx', url: '/api/uploads/settlement.xlsx', category: 'Settlement' }
    ] }]
  };
  const archives = [
    { id: 'formal-audit', projectId: project.id, url: '/api/uploads/audit.pdf', category: 'Audit' },
    { id: 'formal-contract', projectName: project.name, url: '/api/uploads/contract.docx', category: 'Contract' },
    { id: 'wrong-project', projectId: 'different', projectName: project.name, category: 'Contract' },
    { id: 'title-only', title: `${project.name}合同`, category: 'Contract' }
  ];

  assert.deepEqual(getPaymentArchives(oldTenthSchoolPayment, [project], archives).map(item => item.id), [
    'formal-audit', 'formal-contract', 'flow-settlement'
  ]);
});

test('payment archives do not use a same-name project when the explicit id is missing', () => {
  const payment = { ...oldTenthSchoolPayment, projectId: 'unavailable-id' };
  const archive = { id: 'another-contract', projectId: oldTenthSchoolProject.id, category: 'Contract' };
  assert.equal(resolvePaymentProject(payment, [oldTenthSchoolProject]), undefined);
  assert.deepEqual(getPaymentArchives(payment, [oldTenthSchoolProject], [archive]), []);
});

test('an existing workflow file keeps a formal archive with an empty link usable', () => {
  const project = {
    ...oldTenthSchoolProject,
    nodes: [{ attachments: [{ id: 'contract', name: '合同.pdf', url: '/api/uploads/contract.pdf' }] }]
  };
  const archive = { id: 'contract', projectId: project.id, title: '正式合同', category: 'Contract' };
  assert.deepEqual(getPaymentArchives(oldTenthSchoolPayment, [project], [archive]), [
    { ...archive, url: '/api/uploads/contract.pdf' }
  ]);
});
