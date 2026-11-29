-- Corrige a função de trigger handle_company_soft_delete:
-- 1) Compara tipo_perfil = 'EMPRESA' (removendo 'PESSOA_JURIDICA', valor inexistente em tipo_perfil_enum).
-- 2) Seleciona funcionario_id em public.membros_empresa (no lugar de membro_id, coluna inexistente).

CREATE OR REPLACE FUNCTION public.handle_company_soft_delete()
  RETURNS TRIGGER
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public'
  AS $function$
BEGIN
  -- Dispara apenas quando o status muda para 'EXCLUIDO'
  IF NEW.status = 'EXCLUIDO' AND (OLD.status IS DISTINCT FROM 'EXCLUIDO') THEN
    -- Verifica se o perfil excluído é uma empresa (tipo_perfil = 'EMPRESA' ou possui CNPJ)
    IF NEW.tipo_perfil = 'EMPRESA' OR NEW.cnpj IS NOT NULL THEN
      UPDATE public.perfis
      SET status = 'EXCLUIDO'
      WHERE id IN (
        SELECT funcionario_id
        FROM public.membros_empresa
        WHERE empresa_id = NEW.id
      )
      AND status IS DISTINCT FROM 'EXCLUIDO';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
