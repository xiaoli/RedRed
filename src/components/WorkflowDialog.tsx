import { useEffect, useRef, useState } from 'react';
import { Copy, Trash2, X } from 'lucide-react';
import type { Workflow } from '../types';

interface WorkflowDialogProps {
  workflow?: Workflow;
  onClose: () => void;
  onSave: (name: string) => void;
  onCopy: () => void;
  onDelete: () => void;
}

const button = 'inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium';

export function WorkflowDialog({ workflow, onClose, onSave, onCopy, onDelete }: WorkflowDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(workflow?.metadata.name ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    nameField.current?.select();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="manage-workflow-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto w-[min(440px,90vw)] max-w-none rounded-lg border border-gray-200 bg-white p-0 shadow-xl backdrop:bg-gray-900/40"
    >
      <header className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-4">
        <h2 id="manage-workflow-title" className="font-semibold text-gray-900">
          {confirmDelete ? '删除工作流' : workflow ? '管理工作流' : '新建工作流'}
        </h2>
        <button type="button" aria-label="关闭工作流对话框" onClick={onClose} className="rounded-md p-1 text-gray-600 hover:bg-gray-100">
          <X className="h-5 w-5" />
        </button>
      </header>
      {confirmDelete ? (
        <div className="space-y-5 p-5">
          <p className="break-words text-sm text-gray-700">删除「{workflow?.metadata.name}」？</p>
          <footer className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmDelete(false)} className={button + ' text-gray-700 hover:bg-gray-100'}>返回</button>
            <button type="button" onClick={onDelete} className={button + ' bg-red-600 text-white hover:bg-red-700'}>确认删除</button>
          </footer>
        </div>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); if (name.trim()) onSave(name); }} className="space-y-5 p-5">
          <label className="block space-y-1.5 text-sm font-medium text-gray-700">
            <span>工作流名称</span>
            <input ref={nameField} value={name} onChange={(event) => setName(event.target.value)} required placeholder="例如：每周会议纪要" className="w-full rounded-md border border-gray-300 px-3 py-2" />
          </label>
          <footer className="flex flex-wrap items-center gap-1.5">
            {workflow && (
              <>
                <button type="button" onClick={onCopy} className={button + ' text-gray-700 hover:bg-gray-100'}>
                  <Copy className="h-4 w-4" /> 复制
                </button>
                <button type="button" onClick={() => setConfirmDelete(true)} className={button + ' text-red-700 hover:bg-red-50'}>
                  <Trash2 className="h-4 w-4" /> 删除
                </button>
              </>
            )}
            <button type="submit" disabled={!name.trim() || name.trim() === workflow?.metadata.name} className={button + ' ml-auto bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50'}>
              {workflow ? '重命名' : '创建'}
            </button>
          </footer>
        </form>
      )}
    </dialog>
  );
}
